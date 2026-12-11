import { env } from '../../config/env.js';
import { getPool, withTransaction } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { addClinicDays, clinicLocalToUtc, toMysqlUtc, toUtcDate, utcToClinicDate, utcToClinicTime } from '../../lib/time.js';
import { generateOpaqueToken, hashInvitationToken } from '../auth/auth.service.js';
import type { AppointmentStatus, PaymentMethod, PaymentStatus } from '../appointments/appointments.service.js';
import { STANDARD_CONSULTATION_FEE_INR } from '../doctors/doctors.service.js';
import { triggerServerlessEmailDrain } from '../../workers/emailWorker.js';

export async function inviteDoctor(input: {
  adminUserId: number;
  email: string;
  fullName: string;
  specialtyId: number;
  qualification: string;
  consultationRoom: string;
}) {
  const email = input.email.trim().toLowerCase();
  const rawToken = generateOpaqueToken();
  const tokenHash = hashInvitationToken(rawToken);
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
  const inviteUrl = `${env.APP_ORIGIN}/accept-invite?token=${encodeURIComponent(rawToken)}`;

  const invitation = await withTransaction(async (client) => {
    const { rows: existingUser } = await client.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 LIMIT 1',
      [email],
    );
    if (existingUser.length > 0) {
      throw new AppError(409, 'EMAIL_EXISTS', 'A user with this email already exists');
    }

    const { rows: specRows } = await client.query<{ id: string; name: string }>(
      'SELECT id, name FROM specialties WHERE id = $1 LIMIT 1',
      [input.specialtyId],
    );
    const specialty = specRows[0];
    if (!specialty) {
      throw new AppError(404, 'SPECIALTY_NOT_FOUND', 'Specialty not found');
    }

    // Revoke any previous pending invitations for the same email
    await client.query(
      'UPDATE doctor_invitations SET revoked_at = NOW() WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL',
      [email],
    );

    const { rows: invRows } = await client.query<{ id: string }>(
      `INSERT INTO doctor_invitations (
         email, full_name, specialty_id, qualification, consultation_room,
         token_hash, invited_by_user_id, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        email,
        input.fullName.trim(),
        input.specialtyId,
        input.qualification.trim(),
        input.consultationRoom.trim(),
        tokenHash,
        input.adminUserId,
        toMysqlUtc(expiresAt),
      ],
    );

    await client.query(
      `INSERT INTO email_outbox (template, recipient_email, subject, payload_json, max_attempts)
       VALUES ('DOCTOR_INVITATION', $1, $2, $3::jsonb, $4)`,
      [
        email,
        `Invitation to join ${env.CLINIC_NAME} on MediBook`,
        JSON.stringify({
          clinicName: env.CLINIC_NAME,
          fullName: input.fullName.trim(),
          specialtyName: specialty.name,
          inviteUrl,
          expiresAtUtc: expiresAt.toISOString(),
        }),
        env.EMAIL_WORKER_MAX_ATTEMPTS,
      ],
    );

    return {
      invitationId: Number(invRows[0]!.id),
      email,
      fullName: input.fullName.trim(),
      specialtyName: String(specialty.name),
      expiresAtUtc: expiresAt.toISOString(),
    };
  });

  triggerServerlessEmailDrain();
  return invitation;
}

interface AdminInvitationRow {
  id: number | string;
  email: string;
  full_name: string;
  specialty_name: string;
  qualification: string;
  consultation_room: string;
  expires_at: Date | string;
  accepted_at: Date | string | null;
  revoked_at: Date | string | null;
  created_at: Date | string;
}

export async function listDoctorInvitations() {
  const pool = getPool();
  const { rows } = await pool.query<AdminInvitationRow>(
    `SELECT di.id, di.email, di.full_name, s.name AS specialty_name,
            di.qualification, di.consultation_room,
            di.expires_at, di.accepted_at, di.revoked_at, di.created_at
     FROM doctor_invitations di
     JOIN specialties s ON s.id = di.specialty_id
     ORDER BY di.created_at DESC
     LIMIT 50`,
  );

  return rows.map((r) => ({
    id: Number(r.id),
    email: r.email,
    fullName: r.full_name,
    specialtyName: r.specialty_name,
    qualification: r.qualification,
    consultationRoom: r.consultation_room,
    expiresAtUtc: toUtcDate(r.expires_at).toISOString(),
    acceptedAtUtc: r.accepted_at ? toUtcDate(r.accepted_at).toISOString() : null,
    revokedAtUtc: r.revoked_at ? toUtcDate(r.revoked_at).toISOString() : null,
    createdAtUtc: toUtcDate(r.created_at).toISOString(),
  }));
}

export async function updateDoctorProfile(
  doctorId: number,
  input: {
    specialtyId?: number;
    qualification?: string;
    consultationRoom?: string;
    bio?: string | null;
    isBookable?: boolean;
  },
) {
  return withTransaction(async (client) => {
    // Serialize with booking/schedule changes
    const { rows: docRows } = await client.query<{ id: string }>(
      'SELECT id FROM doctor_profiles WHERE id = $1 LIMIT 1 FOR UPDATE',
      [doctorId],
    );
    if (docRows.length === 0) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found');
    }

    const updates: string[] = [];
    const params: unknown[] = [];

    if (input.specialtyId !== undefined) {
      const { rows: specRows } = await client.query<{ id: string }>(
        'SELECT id FROM specialties WHERE id = $1 LIMIT 1',
        [input.specialtyId],
      );
      if (specRows.length === 0) {
        throw new AppError(404, 'SPECIALTY_NOT_FOUND', 'Specialty not found');
      }
      updates.push(`specialty_id = $${params.length + 1}`);
      params.push(input.specialtyId);
    }
    if (input.qualification !== undefined) {
      updates.push(`qualification = $${params.length + 1}`);
      params.push(input.qualification.trim());
    }
    if (input.consultationRoom !== undefined) {
      updates.push(`consultation_room = $${params.length + 1}`);
      params.push(input.consultationRoom.trim());
    }
    if (input.bio !== undefined) {
      updates.push(`bio = $${params.length + 1}`);
      params.push(input.bio?.trim() || null);
    }
    if (input.isBookable !== undefined) {
      updates.push(`is_bookable = $${params.length + 1}`);
      params.push(input.isBookable ? 1 : 0);
    }

    if (updates.length > 0) {
      updates.push('updated_at = NOW()');
      params.push(doctorId);
      await client.query(
        `UPDATE doctor_profiles SET ${updates.join(', ')} WHERE id = $${params.length}`,
        params,
      );
    }

    const { rows: updatedRows } = await client.query<{
      id: string;
      specialty_id: string;
      specialty_name: string;
      qualification: string;
      consultation_room: string;
      consultation_fee_inr: number | string;
      bio: string | null;
      is_bookable: number;
      full_name: string;
    }>(
      `SELECT dp.id, dp.specialty_id, s.name AS specialty_name, dp.qualification,
              dp.consultation_room, dp.consultation_fee_inr, dp.bio, dp.is_bookable, u.full_name
       FROM doctor_profiles dp
       JOIN users u ON u.id = dp.user_id
       JOIN specialties s ON s.id = dp.specialty_id
       WHERE dp.id = $1
       LIMIT 1`,
      [doctorId],
    );
    const d = updatedRows[0]!;
    return {
      id: Number(d.id),
      fullName: String(d.full_name),
      specialtyId: Number(d.specialty_id),
      specialtyName: String(d.specialty_name),
      qualification: String(d.qualification),
      consultationRoom: String(d.consultation_room),
      consultationFeeInr: Number(d.consultation_fee_inr ?? STANDARD_CONSULTATION_FEE_INR),
      bio: d.bio ? String(d.bio) : null,
      isBookable: Boolean(d.is_bookable),
    };
  });
}

interface AdminApptRow {
  id: number | string;
  patient_id: number | string;
  patient_name: string;
  patient_phone: string | null;
  doctor_id: number | string;
  doctor_name: string;
  specialty_name: string;
  consultation_room: string;
  consultation_fee_inr: number | string;
  payment_status: PaymentStatus;
  payment_method: PaymentMethod;
  payment_reference: string | null;
  slot_id: number | string;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  status: AppointmentStatus;
  reason: string;
  cancellation_reason: string | null;
}

export async function listClinicAppointments(filters: {
  date?: string;
  doctorId?: number;
  status?: AppointmentStatus;
}) {
  const pool = getPool();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.date) {
    const startUtc = clinicLocalToUtc(filters.date, '00:00:00');
    const endUtc = clinicLocalToUtc(addClinicDays(filters.date, 1), '00:00:00');
    const p1 = `$${params.length + 1}`;
    const p2 = `$${params.length + 2}`;
    conditions.push(`a.starts_at_utc >= ${p1} AND a.starts_at_utc < ${p2}`);
    params.push(toMysqlUtc(startUtc), toMysqlUtc(endUtc));
  }

  if (filters.doctorId) {
    const p = `$${params.length + 1}`;
    conditions.push(`a.doctor_id = ${p}`);
    params.push(filters.doctorId);
  }

  if (filters.status) {
    const p = `$${params.length + 1}`;
    conditions.push(`a.status = ${p}`);
    params.push(filters.status);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await pool.query<AdminApptRow>(
    `SELECT a.id, a.patient_id, pu.full_name AS patient_name, pu.phone AS patient_phone,
            a.doctor_id, du.full_name AS doctor_name, s.name AS specialty_name,
            dp.consultation_room, a.consultation_fee_inr,
            a.payment_status, a.payment_method, a.payment_reference,
            a.slot_id, a.starts_at_utc, a.ends_at_utc,
            a.status, a.reason, a.cancellation_reason
     FROM appointments a
     JOIN users pu ON pu.id = a.patient_id
     JOIN doctor_profiles dp ON dp.id = a.doctor_id
     JOIN users du ON du.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     ${whereClause}
     ORDER BY a.starts_at_utc DESC
     LIMIT 200`,
    params,
  );

  return rows.map((r) => {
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
      slotId: Number(r.slot_id),
      startsAtUtc: startsAt.toISOString(),
      endsAtUtc: endsAt.toISOString(),
      localDate: utcToClinicDate(startsAt),
      localStartTime: utcToClinicTime(startsAt),
      localEndTime: utcToClinicTime(endsAt),
      status: r.status,
      reason: r.reason,
      cancellationReason: r.cancellation_reason,
    };
  });
}
