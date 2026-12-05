import crypto from 'node:crypto';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { env } from '../../config/env.js';
import { getPool, withTransaction } from '../../db/pool.js';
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

export type AppointmentStatus =
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'RESCHEDULED'
  | 'COMPLETED'
  | 'NO_SHOW';

interface AppointmentViewRow extends RowDataPacket {
  id: number;
  patient_id: number;
  patient_name: string;
  patient_email: string;
  patient_phone: string | null;
  doctor_id: number;
  doctor_name: string;
  specialty_name: string;
  consultation_room: string;
  slot_id: number;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  status: AppointmentStatus;
  reason: string;
  cancellation_reason: string | null;
  rescheduled_to_appointment_id: number | null;
  rescheduled_from_appointment_id: number | null;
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

async function fetchAppointmentDto(conn: PoolConnection, appointmentId: number): Promise<AppointmentDto> {
  const [rows] = await conn.query<AppointmentViewRow[]>(
    `SELECT a.id, a.patient_id, pu.full_name AS patient_name, pu.email AS patient_email,
            pu.phone AS patient_phone, a.doctor_id, du.full_name AS doctor_name,
            s.name AS specialty_name, dp.consultation_room, a.slot_id,
            a.starts_at_utc, a.ends_at_utc, a.status, a.reason, a.cancellation_reason,
            a.rescheduled_to_appointment_id, a.rescheduled_from_appointment_id, a.created_at
     FROM appointments a
     JOIN users pu ON pu.id = a.patient_id
     JOIN doctor_profiles dp ON dp.id = a.doctor_id
     JOIN users du ON du.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     WHERE a.id = ?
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

interface BookingRequestRow extends RowDataPacket {
  id: number;
  request_hash: string;
  status: 'IN_PROGRESS' | 'COMMITTED';
  response_status: number | null;
  response_body_json: unknown;
}

async function acquireIdempotencyLock(
  conn: PoolConnection,
  patientId: number,
  operation: 'BOOK' | 'RESCHEDULE',
  idempotencyKey: string,
  requestHash: string,
): Promise<{ replay: { status: number; body: unknown } | null; bookingRequestId: number }> {
  await conn.query(
    `INSERT IGNORE INTO booking_requests (patient_id, operation, idempotency_key, request_hash, status)
     VALUES (?, ?, ?, ?, 'IN_PROGRESS')`,
    [patientId, operation, idempotencyKey, requestHash],
  );

  const [rows] = await conn.query<BookingRequestRow[]>(
    `SELECT id, request_hash, status, response_status, response_body_json
     FROM booking_requests
     WHERE patient_id = ? AND operation = ? AND idempotency_key = ?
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

interface SlotLockRow extends RowDataPacket {
  id: number;
  doctor_id: number;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  is_open: number;
  active_appointment_id: number | null;
}

interface DoctorLockRow extends RowDataPacket {
  id: number;
  is_bookable: number;
  consultation_room: string;
  doctor_name: string;
  specialty_name: string;
}

export async function bookAppointment(input: {
  patientId: number;
  slotId: number;
  reason?: string;
  idempotencyKey: string;
}): Promise<{ statusCode: number; body: { appointment: AppointmentDto } }> {
  const canonicalPayload = {
    slotId: input.slotId,
    reason: (input.reason ?? '').trim(),
  };
  const requestHash = hashRequestPayload(canonicalPayload);

  const { enqueued, ...response } = await withTransaction(async (conn) => {
    const { replay, bookingRequestId } = await acquireIdempotencyLock(
      conn,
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
    const [slotLookup] = await conn.query<RowDataPacket[]>(
      'SELECT doctor_id FROM appointment_slots WHERE id = ? LIMIT 1',
      [input.slotId],
    );
    const targetDoctorId = slotLookup[0]?.doctor_id ? Number(slotLookup[0].doctor_id) : null;
    if (!targetDoctorId) {
      throw new AppError(404, 'SLOT_NOT_FOUND', 'Appointment slot not found');
    }

    const [docRows] = await conn.query<DoctorLockRow[]>(
      `SELECT dp.id, dp.is_bookable, dp.consultation_room, u.full_name AS doctor_name, s.name AS specialty_name
       FROM doctor_profiles dp
       JOIN users u ON u.id = dp.user_id
       JOIN specialties s ON s.id = dp.specialty_id
       WHERE dp.id = ? AND u.is_active = 1
       LIMIT 1
       FOR SHARE`,
      [targetDoctorId],
    );
    const doctor = docRows[0];
    if (!doctor || !doctor.is_bookable) {
      throw new AppError(409, 'SLOT_UNAVAILABLE', 'Doctor is not currently accepting bookings');
    }

    const [slotRows] = await conn.query<SlotLockRow[]>(
      `SELECT id, doctor_id, starts_at_utc, ends_at_utc, is_open, active_appointment_id
       FROM appointment_slots
       WHERE id = ?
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

    const [apptRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO appointments (patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason)
       VALUES (?, ?, ?, ?, ?, 'CONFIRMED', ?)`,
      [
        input.patientId,
        targetDoctorId,
        slot.id,
        toMysqlUtc(startsAt),
        toMysqlUtc(toUtcDate(slot.ends_at_utc)),
        canonicalPayload.reason,
      ],
    );
    const appointmentId = Number(apptRes.insertId);

    await conn.query(
      'UPDATE appointment_slots SET active_appointment_id = ? WHERE id = ? AND active_appointment_id IS NULL',
      [appointmentId, slot.id],
    );

    await conn.query(
      `INSERT INTO appointment_events (appointment_id, actor_user_id, event_type, metadata_json)
       VALUES (?, ?, 'BOOKED', ?)`,
      [appointmentId, input.patientId, JSON.stringify({ slotId: slot.id })],
    );

    const [patientRows] = await conn.query<RowDataPacket[]>(
      'SELECT email, full_name FROM users WHERE id = ? LIMIT 1',
      [input.patientId],
    );
    const patientEmail = String(patientRows[0]?.email ?? '').trim();
    const patientName = String(patientRows[0]?.full_name ?? '').trim();
    if (!patientEmail) {
      throw new AppError(422, 'PATIENT_EMAIL_MISSING', 'Authenticated patient account has no email address');
    }

    const publicAppBaseUrl = env.APP_ORIGIN.replace(/\/+$/, '');
    const myAppointmentsUrl = `${publicAppBaseUrl}/patient`;

    await conn.query(
      `INSERT INTO email_outbox (template, recipient_email, subject, payload_json, max_attempts)
       VALUES ('APPOINTMENT_CONFIRMED', ?, ?, ?, ?)`,
      [
        patientEmail,
        'Appointment confirmed | MediBook',
        JSON.stringify({
          clinicName: env.CLINIC_NAME,
          patientName,
          doctorName: doctor.doctor_name,
          localDateTime: formatClinicDateTime(startsAt),
          myAppointmentsUrl,
          appointmentId,
        }),
        env.EMAIL_WORKER_MAX_ATTEMPTS,
      ],
    );

    const appointment = await fetchAppointmentDto(conn, appointmentId);
    const responseBody = { appointment };

    await conn.query(
      `UPDATE booking_requests
       SET status = 'COMMITTED', response_status = 201, response_body_json = ?, appointment_id = ?
       WHERE id = ?`,
      [JSON.stringify(responseBody), appointmentId, bookingRequestId],
    );

    return { enqueued: true, statusCode: 201, body: responseBody };
  });

  if (enqueued) {
    triggerServerlessEmailDrain();
  }
  return response;
}

interface AppointmentLockRow extends RowDataPacket {
  id: number;
  patient_id: number;
  doctor_id: number;
  slot_id: number;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  status: AppointmentStatus;
  reason: string;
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

  const { enqueued, ...response } = await withTransaction(async (conn) => {
    const { replay, bookingRequestId } = await acquireIdempotencyLock(
      conn,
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

    const [apptLookup] = await conn.query<AppointmentLockRow[]>(
      `SELECT id, patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason
       FROM appointments
       WHERE id = ?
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

    const [newSlotLookup] = await conn.query<RowDataPacket[]>(
      'SELECT doctor_id FROM appointment_slots WHERE id = ? LIMIT 1',
      [input.newSlotId],
    );
    if (newSlotLookup.length === 0) {
      throw new AppError(404, 'SLOT_NOT_FOUND', 'Target appointment slot not found');
    }
    const newDoctorId = Number(newSlotLookup[0]!.doctor_id);
    const oldDoctorId = Number(existingAppt.doctor_id);

    // Lock doctor_profiles in ascending doctor_id order (FOR SHARE)
    const doctorIds = Array.from(new Set([oldDoctorId, newDoctorId])).sort((a, b) => a - b);
    const [docRows] = await conn.query<DoctorLockRow[]>(
      `SELECT dp.id, dp.is_bookable, dp.consultation_room, u.full_name AS doctor_name, s.name AS specialty_name
       FROM doctor_profiles dp
       JOIN users u ON u.id = dp.user_id
       JOIN specialties s ON s.id = dp.specialty_id
       WHERE dp.id IN (?)
       ORDER BY dp.id ASC
       FOR SHARE`,
      [doctorIds],
    );
    const targetDoctor = docRows.find((d) => Number(d.id) === newDoctorId);
    if (!targetDoctor || !targetDoctor.is_bookable) {
      throw new AppError(409, 'SLOT_UNAVAILABLE', 'Target doctor is not currently accepting bookings');
    }

    // Lock old and new slots in ascending ID order
    const oldSlotId = Number(existingAppt.slot_id);
    const slotIds = [oldSlotId, input.newSlotId].sort((a, b) => a - b);
    const [lockedSlots] = await conn.query<SlotLockRow[]>(
      `SELECT id, doctor_id, starts_at_utc, ends_at_utc, is_open, active_appointment_id
       FROM appointment_slots
       WHERE id IN (?, ?)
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
    const [recheckedAppts] = await conn.query<AppointmentLockRow[]>(
      `SELECT id, patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason
       FROM appointments
       WHERE id = ?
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
    const [newApptRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO appointments (
         patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc,
         status, reason, rescheduled_from_appointment_id
       )
       VALUES (?, ?, ?, ?, ?, 'CONFIRMED', ?, ?)`,
      [
        input.patientId,
        newDoctorId,
        newSlot.id,
        toMysqlUtc(newStartsAt),
        toMysqlUtc(toUtcDate(newSlot.ends_at_utc)),
        effectiveReason,
        lockedOldAppt.id,
      ],
    );
    const newAppointmentId = Number(newApptRes.insertId);

    await conn.query(
      `UPDATE appointments
       SET status = 'RESCHEDULED', rescheduled_to_appointment_id = ?
       WHERE id = ? AND status = 'CONFIRMED'`,
      [newAppointmentId, lockedOldAppt.id],
    );

    // Release old slot only if it still points to the old appointment
    await conn.query(
      'UPDATE appointment_slots SET active_appointment_id = NULL WHERE id = ? AND active_appointment_id = ?',
      [oldSlot.id, lockedOldAppt.id],
    );
    await conn.query(
      'UPDATE appointment_slots SET active_appointment_id = ? WHERE id = ? AND active_appointment_id IS NULL',
      [newAppointmentId, newSlot.id],
    );

    await conn.query(
      `INSERT INTO appointment_events (appointment_id, actor_user_id, event_type, metadata_json)
       VALUES (?, ?, 'RESCHEDULED', ?), (?, ?, 'BOOKED', ?)`,
      [
        lockedOldAppt.id,
        input.patientId,
        JSON.stringify({ replacedByAppointmentId: newAppointmentId, newSlotId: newSlot.id }),
        newAppointmentId,
        input.patientId,
        JSON.stringify({ rescheduledFromAppointmentId: lockedOldAppt.id, slotId: newSlot.id }),
      ],
    );

    const [patientRows] = await conn.query<RowDataPacket[]>(
      'SELECT email, full_name FROM users WHERE id = ? LIMIT 1',
      [input.patientId],
    );
    const patientEmail = String(patientRows[0]?.email ?? '');
    const patientName = String(patientRows[0]?.full_name ?? '');

    await conn.query(
      `INSERT INTO email_outbox (template, recipient_email, subject, payload_json, max_attempts)
       VALUES ('APPOINTMENT_RESCHEDULED', ?, ?, ?, ?)`,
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
          appointmentId: newAppointmentId,
        }),
        env.EMAIL_WORKER_MAX_ATTEMPTS,
      ],
    );

    const appointment = await fetchAppointmentDto(conn, newAppointmentId);
    const responseBody = { appointment };

    await conn.query(
      `UPDATE booking_requests
       SET status = 'COMMITTED', response_status = 200, response_body_json = ?, appointment_id = ?
       WHERE id = ?`,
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
  const dto = await withTransaction(async (conn) => {
    // Read slot_id non-locking first to preserve consistent lock order: appointment_slots -> appointments
    const [lookupRows] = await conn.query<RowDataPacket[]>(
      'SELECT slot_id FROM appointments WHERE id = ? LIMIT 1',
      [input.appointmentId],
    );
    const slotId = lookupRows[0]?.slot_id ? Number(lookupRows[0].slot_id) : null;
    if (!slotId) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }

    await conn.query(
      'SELECT id FROM appointment_slots WHERE id = ? LIMIT 1 FOR UPDATE',
      [slotId],
    );

    const [rows] = await conn.query<AppointmentLockRow[]>(
      `SELECT id, patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason
       FROM appointments
       WHERE id = ?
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
      return fetchAppointmentDto(conn, appt.id);
    }

    if (appt.status !== 'CONFIRMED') {
      throw new AppError(
        409,
        'APPOINTMENT_NOT_CANCELLABLE',
        `Cannot cancel an appointment with status ${appt.status}`,
      );
    }

    const cancelReason = input.reason?.trim() || null;

    await conn.query(
      `UPDATE appointments
       SET status = 'CANCELLED',
           cancellation_reason = ?,
           cancelled_by_user_id = ?,
           cancelled_at_utc = NOW(3)
       WHERE id = ? AND status = 'CONFIRMED'`,
      [cancelReason, input.actor.userId, appt.id],
    );

    // Release slot ONLY if it is still occupied by this exact appointment
    await conn.query(
      'UPDATE appointment_slots SET active_appointment_id = NULL WHERE id = ? AND active_appointment_id = ?',
      [appt.slot_id, appt.id],
    );

    await conn.query(
      `INSERT INTO appointment_events (appointment_id, actor_user_id, event_type, metadata_json)
       VALUES (?, ?, 'CANCELLED', ?)`,
      [appt.id, input.actor.userId, JSON.stringify({ reason: cancelReason })],
    );

    const dto = await fetchAppointmentDto(conn, appt.id);

    const [patientRows] = await conn.query<RowDataPacket[]>(
      'SELECT email FROM users WHERE id = ? LIMIT 1',
      [appt.patient_id],
    );
    const patientEmail = String(patientRows[0]?.email ?? '');

    await conn.query(
      `INSERT INTO email_outbox (template, recipient_email, subject, payload_json, max_attempts)
       VALUES ('APPOINTMENT_CANCELLED', ?, ?, ?, ?)`,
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
  const [rows] = await pool.query<AppointmentViewRow[]>(
    `SELECT a.id, a.patient_id, pu.full_name AS patient_name, pu.email AS patient_email,
            pu.phone AS patient_phone, a.doctor_id, du.full_name AS doctor_name,
            s.name AS specialty_name, dp.consultation_room, a.slot_id,
            a.starts_at_utc, a.ends_at_utc, a.status, a.reason, a.cancellation_reason,
            a.rescheduled_to_appointment_id, a.rescheduled_from_appointment_id, a.created_at
     FROM appointments a
     JOIN users pu ON pu.id = a.patient_id
     JOIN doctor_profiles dp ON dp.id = a.doctor_id
     JOIN users du ON du.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     WHERE a.patient_id = ?
     ORDER BY a.starts_at_utc DESC`,
    [patientId],
  );
  return rows.map(mapAppointmentRow);
}

export async function listDoctorAgenda(doctorId: number, localDate: string): Promise<AppointmentDto[]> {
  const pool = getPool();
  const startUtc = clinicLocalToUtc(localDate, '00:00:00');
  const endUtc = clinicLocalToUtc(addClinicDays(localDate, 1), '00:00:00');

  const [rows] = await pool.query<AppointmentViewRow[]>(
    `SELECT a.id, a.patient_id, pu.full_name AS patient_name, pu.email AS patient_email,
            pu.phone AS patient_phone, a.doctor_id, du.full_name AS doctor_name,
            s.name AS specialty_name, dp.consultation_room, a.slot_id,
            a.starts_at_utc, a.ends_at_utc, a.status, a.reason, a.cancellation_reason,
            a.rescheduled_to_appointment_id, a.rescheduled_from_appointment_id, a.created_at
     FROM appointments a
     JOIN users pu ON pu.id = a.patient_id
     JOIN doctor_profiles dp ON dp.id = a.doctor_id
     JOIN users du ON du.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     WHERE a.doctor_id = ?
       AND a.starts_at_utc >= ?
       AND a.starts_at_utc < ?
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
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<AppointmentLockRow[]>(
      `SELECT id, patient_id, doctor_id, slot_id, starts_at_utc, ends_at_utc, status, reason
       FROM appointments
       WHERE id = ?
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

    await conn.query(
      `UPDATE appointments
       SET status = ?, completed_at_utc = NOW(3)
       WHERE id = ? AND status = 'CONFIRMED'`,
      [input.outcome, appt.id],
    );

    await conn.query(
      `INSERT INTO appointment_events (appointment_id, actor_user_id, event_type, metadata_json)
       VALUES (?, ?, ?, ?)`,
      [appt.id, input.actorUserId, input.outcome, JSON.stringify({ markedByDoctorId: input.doctorId })],
    );

    return fetchAppointmentDto(conn, appt.id);
  });
}
