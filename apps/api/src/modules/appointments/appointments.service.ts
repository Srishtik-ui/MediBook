import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { getPool, withTransaction, type DbQueryClient } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import {
  addClinicDays,
  clinicLocalToUtc,
  formatClinicDateTime,
  toMysqlUtc,
  toUtcDate,
  utcToClinicDate,
  utcToClinicTime,
} from '../../lib/time.js';
import type { AuthUser } from '../../middleware/auth.js';
import { triggerServerlessEmailDrain } from '../../workers/emailWorker.js';
import { STANDARD_CONSULTATION_FEE_INR } from '../doctors/doctors.service.js';

export type AppointmentStatus =
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'RESCHEDULED'
  | 'COMPLETED'
  | 'NO_SHOW';

export type PaymentStatus = 'PAID' | 'PAY_AT_CLINIC' | 'REFUNDED';
export type PaymentMethod = 'UPI' | 'CARD' | 'NETBANKING' | 'PAY_AT_CLINIC';

interface AppointmentViewRow {
  id: number | string;
  patient_id: number | string;
  patient_name: string;
  patient_email: string;
  patient_phone: string | null;
  doctor_id: number | string;
  doctor_name: string;
  specialty_name: string;
  consultation_room: string;
  consultation_fee_inr: number | string;
  payment_status: PaymentStatus;
  payment_method: PaymentMethod;
  payment_reference: string | null;
  paid_at_utc: Date | string | null;
  slot_id: number | string;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  status: AppointmentStatus;
  reason: string;
  cancellation_reason: string | null;
  rescheduled_to_appointment_id: number | string | null;
  rescheduled_from_appointment_id: number | string | null;
  created_at: Date | string;
}

export interface AppointmentDto {
  id: number;
  patientId: number;
  patientName: string;
  patientPhone: string | null;
  doctorId: number;
  doctorName: string;
  specialtyName: string;
  consultationRoom: string;
  consultationFeeInr: number;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  paymentReference: string | null;
  paidAtUtc: string | null;
  slotId: number;
  startsAtUtc: string;
  endsAtUtc: string;
  localDate: string;
  localStartTime: string;
  localEndTime: string;
  status: AppointmentStatus;
  reason: string;
  cancellationReason: string | null;
  rescheduledToAppointmentId: number | null;
  rescheduledFromAppointmentId: number | null;
  createdAtUtc: string;
}

function mapAppointmentRow(r: AppointmentViewRow): AppointmentDto {
  const startsAt = toUtcDate(r.starts_at_utc);
  const endsAt = toUtcDate(r.ends_at_utc);
  return {
    id: Number(r.id),
    patientId: Number(r.patient_id),
    patientName: r.patient_name,
    patientPhone: r.patient_phone,
    doctorId: Number(r.doctor_id),
    doctorName: r.doctor_name,
    specialtyName: r.specialty_name,
    consultationRoom: r.consultation_room,
    consultationFeeInr: Number(r.consultation_fee_inr ?? STANDARD_CONSULTATION_FEE_INR),
    paymentStatus: r.payment_status ?? 'PAID',
    paymentMethod: r.payment_method ?? 'UPI',
    paymentReference: r.payment_reference ?? null,
    paidAtUtc: r.paid_at_utc ? toUtcDate(r.paid_at_utc).toISOString() : null,
    slotId: Number(r.slot_id),
    startsAtUtc: startsAt.toISOString(),
    endsAtUtc: endsAt.toISOString(),
    localDate: utcToClinicDate(startsAt),
    localStartTime: utcToClinicTime(startsAt),
    localEndTime: utcToClinicTime(endsAt),
    status: r.status,
    reason: r.reason,
    cancellationReason: r.cancellation_reason,
    rescheduledToAppointmentId: r.rescheduled_to_appointment_id
      ? Number(r.rescheduled_to_appointment_id)
      : null,
    rescheduledFromAppointmentId: r.rescheduled_from_appointment_id
      ? Number(r.rescheduled_from_appointment_id)
      : null,
    createdAtUtc: toUtcDate(r.created_at).toISOString(),
  };
}

async function fetchAppointmentDto(client: DbQueryClient, appointmentId: number): Promise<AppointmentDto> {
  const { rows } = await client.query<AppointmentViewRow>(
    `SELECT a.id, a.patient_id, pu.full_name AS patient_name, pu.email AS patient_email,
            pu.phone AS patient_phone, a.doctor_id, du.full_name AS doctor_name,
            s.name AS specialty_name, dp.consultation_room, a.consultation_fee_inr,
            a.payment_status, a.payment_method, a.payment_reference, a.paid_at_utc, a.slot_id,
            a.starts_at_utc, a.ends_at_utc, a.status, a.reason, a.cancellation_reason,
            a.rescheduled_to_appointment_id, a.rescheduled_from_appointment_id, a.created_at
     FROM appointments a
     JOIN users pu ON pu.id = a.patient_id
     JOIN doctor_profiles dp ON dp.id = a.doctor_id
     JOIN users du ON du.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     WHERE a.id = $1
     LIMIT 1`,
    [appointmentId],
  );
  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
  }
  return mapAppointmentRow(row);
}

function hashRequestPayload(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

interface BookingRequestRow {
  id: number | string;
  request_hash: string;
  status: 'IN_PROGRESS' | 'COMMITTED';
  response_status: number | null;
  response_body_json: unknown;
}

async function acquireIdempotencyLock(
  client: DbQueryClient,
  patientId: number,
  operation: 'BOOK' | 'RESCHEDULE',
  idempotencyKey: string,
  requestHash: string,
): Promise<{ replay: { status: number; body: unknown } | null; bookingRequestId: number }> {
  await client.query(
    `INSERT INTO booking_requests (patient_id, operation, idempotency_key, request_hash, status)
     VALUES ($1, $2, $3, $4, 'IN_PROGRESS')
     ON CONFLICT (patient_id, operation, idempotency_key) DO NOTHING`,
    [patientId, operation, idempotencyKey, requestHash],
  );

  const { rows } = await client.query<BookingRequestRow>(
    `SELECT id, request_hash, status, response_status, response_body_json
     FROM booking_requests
     WHERE patient_id = $1 AND operation = $2 AND idempotency_key = $3
     LIMIT 1
     FOR UPDATE`,
    [patientId, operation, idempotencyKey],
  );

  const row = rows[0]!;
  if (row.request_hash !== requestHash) {
    throw new AppError(
      409,
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key was already used with a different request payload',
    );
  }

  if (row.status === 'COMMITTED' && row.response_status && row.response_body_json) {
    const body =
      typeof row.response_body_json === 'string'
        ? JSON.parse(row.response_body_json)
        : row.response_body_json;
    return {
      replay: { status: Number(row.response_status), body },
      bookingRequestId: Number(row.id),
    };
  }

  return { replay: null, bookingRequestId: Number(row.id) };
}

interface SlotLockRow {
  id: number | string;
  doctor_id: number | string;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  is_open: number;
  active_appointment_id: number | string | null;
}

interface DoctorLockRow {
  id: number | string;
  is_bookable: number;
  consultation_room: string;
  consultation_fee_inr: number | string;
  doctor_name: string;
  specialty_name: string;
}

export async function bookAppointment(input: {
  patientId: number;
  slotId: number;
  reason?: string;
  paymentMethod?: PaymentMethod;
  idempotencyKey: string;
}): Promise<{ statusCode: number; body: { appointment: AppointmentDto } }> {
  const paymentMethod: PaymentMethod = input.paymentMethod ?? 'UPI';
  const canonicalPayload = {
    slotId: input.slotId,
    reason: (input.reason ?? '').trim(),
    paymentMethod,
  };
  const requestHash = hashRequestPayload(canonicalPayload);

  const { enqueued, ...response } = await withTransaction(async (client) => {
    const { replay, bookingRequestId } = await acquireIdempotencyLock(
      client,
      input.patientId,
      'BOOK',
      input.idempotencyKey,
      requestHash,
    );

    if (replay) {
      return {
        enqueued: false,
        statusCode: replay.status,
        body: replay.body as { appointment: AppointmentDto },
      };
    }

    // Determine doctor_id for consistent lock order: doctor_profiles (FOR SHARE) -> appointment_slots (FOR UPDATE)
    const { rows: slotLookup } = await client.query<{ doctor_id: string }>(
      'SELECT doctor_id FROM appointment_slots WHERE id = $1 LIMIT 1',
      [input.slotId],
    );
    const targetDoctorId = slotLookup[0]?.doctor_id ? Number(slotLookup[0].doctor_id) : null;
    if (!targetDoctorId) {
      throw new AppError(404, 'SLOT_NOT_FOUND', 'Appointment slot not found');
    }

    const { rows: docRows } = await client.query<DoctorLockRow>(
      `SELECT dp.id, dp.is_bookable, dp.consultation_room, dp.consultation_fee_inr,
              u.full_name AS doctor_name, s.name AS specialty_name
       FROM doctor_profiles dp
       JOIN users u ON u.id = dp.user_id
       JOIN specialties s ON s.id = dp.specialty_id
       WHERE dp.id = $1 AND u.is_active = 1
       LIMIT 1
       FOR SHARE OF dp`,
      [targetDoctorId],
    );
    const doctor = docRows[0];
    if (!doctor || !doctor.is_bookable) {
      throw new AppError(409, 'SLOT_UNAVAILABLE', 'Doctor is not currently accepting bookings');
    }
    if (Number(doctor.consultation_fee_inr) !== STANDARD_CONSULTATION_FEE_INR) {
      throw new AppError(400, 'INVALID_CONSULTATION_FEE', `Consultation fee must be ₹${STANDARD_CONSULTATION_FEE_INR}`);
    }
    const consultationFeeInr = STANDARD_CONSULTATION_FEE_INR;

    const { rows: slotRows } = await client.query<SlotLockRow>(
      `SELECT id, doctor_id, starts_at_utc, ends_at_utc, is_open, active_appointment_id
       FROM appointment_slots
       WHERE id = $1
       LIMIT 1
       FOR UPDATE`,
      [input.slotId],
    );
    const slot = slotRows[0];
    if (!slot) {
      throw new AppError(404, 'SLOT_NOT_FOUND', 'Appointment slot not found');
    }

    const startsAt = toUtcDate(slot.starts_at_utc);
    if (!slot.is_open || slot.active_appointment_id !== null || startsAt.getTime() <= Date.now()) {
      throw new AppError(409, 'SLOT_UNAVAILABLE', 'Selected time slot is no longer available');
    }

    const paymentStatus: PaymentStatus =
      paymentMethod === 'PAY_AT_CLINIC' ? 'PAY_AT_CLINIC' : 'PAID';
    const paymentReference = `${
      paymentMethod === 'PAY_AT_CLINIC' ? 'MBCLINIC' : 'MBPAY'
    }-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const paidAtUtc = paymentStatus === 'PAID' ? toMysqlUtc(new Date()) : null;

    const { rows: apptRows } = await client.query<{ id: string }>(
      `INSERT INTO appointments (
         patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason,
         consultation_fee_inr, payment_status, payment_method, payment_reference, paid_at_utc
       )
       VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        input.patientId,
        targetDoctorId,
        slot.id,
        toMysqlUtc(startsAt),
        toMysqlUtc(toUtcDate(slot.ends_at_utc)),
        canonicalPayload.reason,
        consultationFeeInr,
        paymentStatus,
        paymentMethod,
        paymentReference,
        paidAtUtc,
      ],
    );
    const appointmentId = Number(apptRows[0]!.id);

    await client.query(
      'UPDATE appointment_slots SET active_appointment_id = $1 WHERE id = $2 AND active_appointment_id IS NULL',
      [appointmentId, slot.id],
    );

    await client.query(
      `INSERT INTO appointment_events (appointment_id, actor_user_id, event_type, metadata_json)
       VALUES ($1, $2, 'BOOKED', $3::jsonb)`,
      [
        appointmentId,
        input.patientId,
        JSON.stringify({
          slotId: Number(slot.id),
          consultationFeeInr,
          paymentStatus,
          paymentMethod,
          paymentReference,
        }),
      ],
    );

    const { rows: patientRows } = await client.query<{ email: string; full_name: string }>(
      'SELECT email, full_name FROM users WHERE id = $1 LIMIT 1',
      [input.patientId],
    );
    const patientEmail = String(patientRows[0]?.email ?? '').trim();
    const patientName = String(patientRows[0]?.full_name ?? '').trim();
    if (!patientEmail) {
      throw new AppError(422, 'PATIENT_EMAIL_MISSING', 'Authenticated patient account has no email address');
    }

    const publicAppBaseUrl = env.APP_ORIGIN.replace(/\/+$/, '');
    const myAppointmentsUrl = `${publicAppBaseUrl}/patient`;

    await client.query(
      `INSERT INTO email_outbox (template, recipient_email, subject, payload_json, max_attempts)
       VALUES ('APPOINTMENT_CONFIRMED', $1, $2, $3::jsonb, $4)`,
      [
        patientEmail,
        'Appointment confirmed | MediBook',
        JSON.stringify({
          clinicName: env.CLINIC_NAME,
          patientName,
          doctorName: doctor.doctor_name,
          localDateTime: formatClinicDateTime(startsAt),
          consultationFeeInr,
          paymentStatus,
          paymentMethod,
          paymentReference,
          myAppointmentsUrl,
          appointmentId,
        }),
        env.EMAIL_WORKER_MAX_ATTEMPTS,
      ],
    );

    const appointment = await fetchAppointmentDto(client, appointmentId);
    const responseBody = { appointment };

    await client.query(
      `UPDATE booking_requests
       SET status = 'COMMITTED', response_status = 201, response_body_json = $1::jsonb, appointment_id = $2, updated_at = NOW()
       WHERE id = $3`,
      [JSON.stringify(responseBody), appointmentId, bookingRequestId],
    );

    return { enqueued: true, statusCode: 201, body: responseBody };
  });

  if (enqueued) {
    triggerServerlessEmailDrain();
  }
  return response;
}

interface AppointmentLockRow {
  id: number | string;
  patient_id: number | string;
  doctor_id: number | string;
  slot_id: number | string;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  status: AppointmentStatus;
  reason: string;
  payment_status?: PaymentStatus;
  payment_method?: PaymentMethod;
  payment_reference?: string | null;
  paid_at_utc?: Date | string | null;
}

export async function rescheduleAppointment(input: {
  appointmentId: number;
  patientId: number;
  newSlotId: number;
  reason?: string;
  idempotencyKey: string;
}): Promise<{ statusCode: number; body: { appointment: AppointmentDto } }> {
  const canonicalPayload = {
    appointmentId: input.appointmentId,
    newSlotId: input.newSlotId,
    reason: input.reason?.trim() ?? null,
  };
  const requestHash = hashRequestPayload(canonicalPayload);

  const { enqueued, ...response } = await withTransaction(async (client) => {
    const { replay, bookingRequestId } = await acquireIdempotencyLock(
      client,
      input.patientId,
      'RESCHEDULE',
      input.idempotencyKey,
      requestHash,
    );

    if (replay) {
      return {
        enqueued: false,
        statusCode: replay.status,
        body: replay.body as { appointment: AppointmentDto },
      };
    }

    const { rows: apptLookup } = await client.query<AppointmentLockRow>(
      `SELECT id, patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason
       FROM appointments
       WHERE id = $1
       LIMIT 1`,
      [input.appointmentId],
    );
    const existingAppt = apptLookup[0];
    if (!existingAppt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }
    if (Number(existingAppt.patient_id) !== input.patientId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only reschedule your own appointments');
    }
    if (existingAppt.status !== 'CONFIRMED') {
      throw new AppError(409, 'APPOINTMENT_NOT_RESCHEDULABLE', 'Only confirmed appointments can be rescheduled');
    }
    if (Number(existingAppt.slot_id) === input.newSlotId) {
      throw new AppError(400, 'SAME_SLOT', 'Please choose a different time slot');
    }

    const { rows: newSlotLookup } = await client.query<{ doctor_id: string }>(
      'SELECT doctor_id FROM appointment_slots WHERE id = $1 LIMIT 1',
      [input.newSlotId],
    );
    if (newSlotLookup.length === 0) {
      throw new AppError(404, 'SLOT_NOT_FOUND', 'Target appointment slot not found');
    }
    const newDoctorId = Number(newSlotLookup[0]!.doctor_id);
    const oldDoctorId = Number(existingAppt.doctor_id);

    // Lock doctor_profiles in ascending doctor_id order (FOR SHARE)
    const doctorIds = Array.from(new Set([oldDoctorId, newDoctorId])).sort((a, b) => a - b);
    const { rows: docRows } = await client.query<DoctorLockRow>(
      `SELECT dp.id, dp.is_bookable, dp.consultation_room, dp.consultation_fee_inr,
              u.full_name AS doctor_name, s.name AS specialty_name
       FROM doctor_profiles dp
       JOIN users u ON u.id = dp.user_id
       JOIN specialties s ON s.id = dp.specialty_id
       WHERE dp.id = ANY($1::bigint[])
       ORDER BY dp.id ASC
       FOR SHARE OF dp`,
      [doctorIds],
    );
    const targetDoctor = docRows.find((d) => Number(d.id) === newDoctorId);
    if (!targetDoctor || !targetDoctor.is_bookable) {
      throw new AppError(409, 'SLOT_UNAVAILABLE', 'Target doctor is not currently accepting bookings');
    }
    if (Number(targetDoctor.consultation_fee_inr) !== STANDARD_CONSULTATION_FEE_INR) {
      throw new AppError(400, 'INVALID_CONSULTATION_FEE', `Consultation fee must be ₹${STANDARD_CONSULTATION_FEE_INR}`);
    }
    const consultationFeeInr = STANDARD_CONSULTATION_FEE_INR;

    // Lock old and new slots in ascending ID order
    const oldSlotId = Number(existingAppt.slot_id);
    const slotIds = [oldSlotId, input.newSlotId].sort((a, b) => a - b);
    const { rows: lockedSlots } = await client.query<SlotLockRow>(
      `SELECT id, doctor_id, starts_at_utc, ends_at_utc, is_open, active_appointment_id
       FROM appointment_slots
       WHERE id IN ($1, $2)
       ORDER BY id ASC
       FOR UPDATE`,
      [slotIds[0], slotIds[1]],
    );

    const oldSlot = lockedSlots.find((s) => Number(s.id) === oldSlotId);
    const newSlot = lockedSlots.find((s) => Number(s.id) === input.newSlotId);

    if (!oldSlot || !newSlot) {
      throw new AppError(404, 'SLOT_NOT_FOUND', 'Appointment slot not found');
    }

    // Re-lock and verify existing appointment
    const { rows: recheckedAppts } = await client.query<AppointmentLockRow>(
      `SELECT id, patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason,
              payment_status, payment_method, payment_reference, paid_at_utc
       FROM appointments
       WHERE id = $1
       LIMIT 1
       FOR UPDATE`,
      [input.appointmentId],
    );
    const lockedOldAppt = recheckedAppts[0]!;
    if (lockedOldAppt.status !== 'CONFIRMED') {
      throw new AppError(409, 'APPOINTMENT_NOT_RESCHEDULABLE', 'Only confirmed appointments can be rescheduled');
    }

    const newStartsAt = toUtcDate(newSlot.starts_at_utc);
    if (!newSlot.is_open || newSlot.active_appointment_id !== null || newStartsAt.getTime() <= Date.now()) {
      throw new AppError(409, 'SLOT_UNAVAILABLE', 'Target time slot is no longer available');
    }

    const effectiveReason = canonicalPayload.reason ?? lockedOldAppt.reason;
    const carriedPaymentStatus: PaymentStatus = lockedOldAppt.payment_status ?? 'PAID';
    const carriedPaymentMethod: PaymentMethod = lockedOldAppt.payment_method ?? 'UPI';
    const carriedPaymentReference = lockedOldAppt.payment_reference ?? null;
    const carriedPaidAt = lockedOldAppt.paid_at_utc ? toMysqlUtc(toUtcDate(lockedOldAppt.paid_at_utc)) : null;

    const { rows: newApptRows } = await client.query<{ id: string }>(
      `INSERT INTO appointments (
         patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc,
         status, reason, consultation_fee_inr,
         payment_status, payment_method, payment_reference, paid_at_utc,
         rescheduled_from_appointment_id
       )
       VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', $6, $7, $8, $9, $10, $11, $12)
       RETURNING id`,
      [
        input.patientId,
        newDoctorId,
        newSlot.id,
        toMysqlUtc(newStartsAt),
        toMysqlUtc(toUtcDate(newSlot.ends_at_utc)),
        effectiveReason,
        consultationFeeInr,
        carriedPaymentStatus,
        carriedPaymentMethod,
        carriedPaymentReference,
        carriedPaidAt,
        lockedOldAppt.id,
      ],
    );
    const newAppointmentId = Number(newApptRows[0]!.id);

    await client.query(
      `UPDATE appointments
       SET status = 'RESCHEDULED', rescheduled_to_appointment_id = $1, updated_at = NOW()
       WHERE id = $2 AND status = 'CONFIRMED'`,
      [newAppointmentId, lockedOldAppt.id],
    );

    // Release old slot only if it still points to the old appointment
    await client.query(
      'UPDATE appointment_slots SET active_appointment_id = NULL, updated_at = NOW() WHERE id = $1 AND active_appointment_id = $2',
      [oldSlot.id, lockedOldAppt.id],
    );
    await client.query(
      'UPDATE appointment_slots SET active_appointment_id = $1, updated_at = NOW() WHERE id = $2 AND active_appointment_id IS NULL',
      [newAppointmentId, newSlot.id],
    );

    await client.query(
      `INSERT INTO appointment_events (appointment_id, actor_user_id, event_type, metadata_json)
       VALUES ($1, $2, 'RESCHEDULED', $3::jsonb), ($4, $5, 'BOOKED', $6::jsonb)`,
      [
        lockedOldAppt.id,
        input.patientId,
        JSON.stringify({ replacedByAppointmentId: newAppointmentId, newSlotId: Number(newSlot.id) }),
        newAppointmentId,
        input.patientId,
        JSON.stringify({ rescheduledFromAppointmentId: Number(lockedOldAppt.id), slotId: Number(newSlot.id) }),
      ],
    );

    const { rows: patientRows } = await client.query<{ email: string; full_name: string }>(
      'SELECT email, full_name FROM users WHERE id = $1 LIMIT 1',
      [input.patientId],
    );
    const patientEmail = String(patientRows[0]?.email ?? '');
    const patientName = String(patientRows[0]?.full_name ?? '');

    await client.query(
      `INSERT INTO email_outbox (template, recipient_email, subject, payload_json, max_attempts)
       VALUES ('APPOINTMENT_RESCHEDULED', $1, $2, $3::jsonb, $4)`,
      [
        patientEmail,
        `Appointment Rescheduled with ${targetDoctor.doctor_name} (${formatClinicDateTime(newStartsAt)})`,
        JSON.stringify({
          clinicName: env.CLINIC_NAME,
          patientName,
          doctorName: targetDoctor.doctor_name,
          specialtyName: targetDoctor.specialty_name,
          consultationRoom: targetDoctor.consultation_room,
          previousLocalDateTime: formatClinicDateTime(toUtcDate(lockedOldAppt.starts_at_utc)),
          localDateTime: formatClinicDateTime(newStartsAt),
          consultationFeeInr,
          appointmentId: newAppointmentId,
        }),
        env.EMAIL_WORKER_MAX_ATTEMPTS,
      ],
    );

    const appointment = await fetchAppointmentDto(client, newAppointmentId);
    const responseBody = { appointment };

    await client.query(
      `UPDATE booking_requests
       SET status = 'COMMITTED', response_status = 200, response_body_json = $1::jsonb, appointment_id = $2, updated_at = NOW()
       WHERE id = $3`,
      [JSON.stringify(responseBody), newAppointmentId, bookingRequestId],
    );

    return { enqueued: true, statusCode: 200, body: responseBody };
  });

  if (enqueued) {
    triggerServerlessEmailDrain();
  }
  return response;
}

export async function cancelAppointment(input: {
  appointmentId: number;
  actor: AuthUser;
  reason?: string;
}): Promise<AppointmentDto> {
  const dto = await withTransaction(async (client) => {
    // Read slot_id non-locking first to preserve consistent lock order: appointment_slots -> appointments
    const { rows: lookupRows } = await client.query<{ slot_id: string }>(
      'SELECT slot_id FROM appointments WHERE id = $1 LIMIT 1',
      [input.appointmentId],
    );
    const slotId = lookupRows[0]?.slot_id ? Number(lookupRows[0].slot_id) : null;
    if (!slotId) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }

    await client.query(
      'SELECT id FROM appointment_slots WHERE id = $1 LIMIT 1 FOR UPDATE',
      [slotId],
    );

    const { rows } = await client.query<AppointmentLockRow>(
      `SELECT id, patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason
       FROM appointments
       WHERE id = $1
       LIMIT 1
       FOR UPDATE`,
      [input.appointmentId],
    );
    const appt = rows[0];
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }

    if (input.actor.role === 'PATIENT' && Number(appt.patient_id) !== input.actor.userId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only cancel your own appointments');
    }
    if (input.actor.role === 'DOCTOR') {
      throw new AppError(403, 'FORBIDDEN', 'Doctors cannot cancel appointments directly');
    }

    // Idempotent if already cancelled — never touches the slot
    if (appt.status === 'CANCELLED') {
      return fetchAppointmentDto(client, Number(appt.id));
    }

    if (appt.status !== 'CONFIRMED') {
      throw new AppError(
        409,
        'APPOINTMENT_NOT_CANCELLABLE',
        `Cannot cancel an appointment with status ${appt.status}`,
      );
    }

    const cancelReason = input.reason?.trim() || null;

    await client.query(
      `UPDATE appointments
       SET status = 'CANCELLED',
           cancellation_reason = $1,
           cancelled_by_user_id = $2,
           cancelled_at_utc = NOW(),
           payment_status = CASE WHEN payment_status = 'PAID' THEN 'REFUNDED' ELSE payment_status END,
           updated_at = NOW()
       WHERE id = $3 AND status = 'CONFIRMED'`,
      [cancelReason, input.actor.userId, appt.id],
    );

    // Release slot ONLY if it is still occupied by this exact appointment
    await client.query(
      'UPDATE appointment_slots SET active_appointment_id = NULL, updated_at = NOW() WHERE id = $1 AND active_appointment_id = $2',
      [appt.slot_id, appt.id],
    );

    await client.query(
      `INSERT INTO appointment_events (appointment_id, actor_user_id, event_type, metadata_json)
       VALUES ($1, $2, 'CANCELLED', $3::jsonb)`,
      [appt.id, input.actor.userId, JSON.stringify({ reason: cancelReason })],
    );

    const dto = await fetchAppointmentDto(client, Number(appt.id));

    const { rows: patientRows } = await client.query<{ email: string }>(
      'SELECT email FROM users WHERE id = $1 LIMIT 1',
      [appt.patient_id],
    );
    const patientEmail = String(patientRows[0]?.email ?? '');

    await client.query(
      `INSERT INTO email_outbox (template, recipient_email, subject, payload_json, max_attempts)
       VALUES ('APPOINTMENT_CANCELLED', $1, $2, $3::jsonb, $4)`,
      [
        patientEmail,
        `Appointment Cancelled (${formatClinicDateTime(toUtcDate(appt.starts_at_utc))})`,
        JSON.stringify({
          clinicName: env.CLINIC_NAME,
          patientName: dto.patientName,
          doctorName: dto.doctorName,
          localDateTime: formatClinicDateTime(toUtcDate(appt.starts_at_utc)),
          appointmentId: dto.id,
        }),
        env.EMAIL_WORKER_MAX_ATTEMPTS,
      ],
    );

    return dto;
  });

  triggerServerlessEmailDrain();
  return dto;
}

export async function listPatientAppointments(patientId: number): Promise<AppointmentDto[]> {
  const pool = getPool();
  const { rows } = await pool.query<AppointmentViewRow>(
    `SELECT a.id, a.patient_id, pu.full_name AS patient_name, pu.email AS patient_email,
            pu.phone AS patient_phone, a.doctor_id, du.full_name AS doctor_name,
            s.name AS specialty_name, dp.consultation_room, a.consultation_fee_inr,
            a.payment_status, a.payment_method, a.payment_reference, a.paid_at_utc, a.slot_id,
            a.starts_at_utc, a.ends_at_utc, a.status, a.reason, a.cancellation_reason,
            a.rescheduled_to_appointment_id, a.rescheduled_from_appointment_id, a.created_at
     FROM appointments a
     JOIN users pu ON pu.id = a.patient_id
     JOIN doctor_profiles dp ON dp.id = a.doctor_id
     JOIN users du ON du.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     WHERE a.patient_id = $1
     ORDER BY a.starts_at_utc DESC`,
    [patientId],
  );
  return rows.map(mapAppointmentRow);
}

export async function listDoctorAgenda(doctorId: number, localDate: string): Promise<AppointmentDto[]> {
  const pool = getPool();
  const startUtc = clinicLocalToUtc(localDate, '00:00:00');
  const endUtc = clinicLocalToUtc(addClinicDays(localDate, 1), '00:00:00');

  const { rows } = await pool.query<AppointmentViewRow>(
    `SELECT a.id, a.patient_id, pu.full_name AS patient_name, pu.email AS patient_email,
            pu.phone AS patient_phone, a.doctor_id, du.full_name AS doctor_name,
            s.name AS specialty_name, dp.consultation_room, a.consultation_fee_inr,
            a.payment_status, a.payment_method, a.payment_reference, a.paid_at_utc, a.slot_id,
            a.starts_at_utc, a.ends_at_utc, a.status, a.reason, a.cancellation_reason,
            a.rescheduled_to_appointment_id, a.rescheduled_from_appointment_id, a.created_at
     FROM appointments a
     JOIN users pu ON pu.id = a.patient_id
     JOIN doctor_profiles dp ON dp.id = a.doctor_id
     JOIN users du ON du.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     WHERE a.doctor_id = $1
       AND a.starts_at_utc >= $2
       AND a.starts_at_utc < $3
     ORDER BY a.starts_at_utc ASC`,
    [doctorId, toMysqlUtc(startUtc), toMysqlUtc(endUtc)],
  );
  return rows.map(mapAppointmentRow);
}

export async function markAppointmentOutcome(input: {
  appointmentId: number;
  doctorId: number;
  actorUserId: number;
  outcome: 'COMPLETED' | 'NO_SHOW';
}): Promise<AppointmentDto> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<AppointmentLockRow>(
      `SELECT id, patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason
       FROM appointments
       WHERE id = $1
       LIMIT 1
       FOR UPDATE`,
      [input.appointmentId],
    );
    const appt = rows[0];
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }

    if (Number(appt.doctor_id) !== input.doctorId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only update your own assigned appointments');
    }

    if (appt.status !== 'CONFIRMED') {
      throw new AppError(
        409,
        'APPOINTMENT_NOT_UPDATABLE',
        `Cannot mark appointment as ${input.outcome} when status is ${appt.status}`,
      );
    }

    if (toUtcDate(appt.ends_at_utc).getTime() > Date.now()) {
      throw new AppError(
        409,
        'APPOINTMENT_NOT_ENDED',
        'Appointments can only be marked completed or no-show after their scheduled end time',
      );
    }

    await client.query(
      `UPDATE appointments
       SET status = $1, completed_at_utc = NOW(), updated_at = NOW()
       WHERE id = $2 AND status = 'CONFIRMED'`,
      [input.outcome, appt.id],
    );

    await client.query(
      `INSERT INTO appointment_events (appointment_id, actor_user_id, event_type, metadata_json)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [appt.id, input.actorUserId, input.outcome, JSON.stringify({ markedByDoctorId: input.doctorId })],
    );

    return fetchAppointmentDto(client, Number(appt.id));
  });
}
