import type { RowDataPacket } from 'mysql2/promise';
import { getPool, withTransaction } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import {
  addClinicDays,
  clinicLocalToUtc,
  toMysqlUtc,
  toUtcDate,
  utcToClinicDate,
  utcToClinicTime,
} from '../../lib/time.js';
import { regenerateDoctorSlotsInTx } from '../availability/slotGenerator.service.js';

interface SpecialtyRow extends RowDataPacket {
  id: number;
  name: string;
  slug: string;
}

interface DoctorDirectoryRow extends RowDataPacket {
  doctor_id: number;
  user_id: number;
  full_name: string;
  specialty_id: number;
  specialty_name: string;
  specialty_slug: string;
  qualification: string;
  consultation_room: string;
  bio: string | null;
  is_bookable: number;
  next_available_utc: Date | string | null;
}

interface SlotRow extends RowDataPacket {
  id: number;
  doctor_id: number;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  is_open: number;
  active_appointment_id: number | null;
}

export async function listSpecialties() {
  const pool = getPool();
  const [rows] = await pool.query<SpecialtyRow[]>(
    'SELECT id, name, slug FROM specialties ORDER BY name ASC',
  );
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    slug: r.slug,
  }));
}

export async function searchDoctors(filters: {
  q?: string;
  specialty?: string;
  includeUnbookable?: boolean;
}) {
  const pool = getPool();
  const conditions: string[] = ['u.is_active = 1'];
  const params: unknown[] = [];

  if (!filters.includeUnbookable) {
    conditions.push('dp.is_bookable = 1');
  }

  if (filters.q && filters.q.trim()) {
    const escaped = filters.q.trim().replace(/[\\%_]/g, '\\$&');
    const like = `%${escaped}%`;
    conditions.push(
      "(u.full_name LIKE ? ESCAPE '\\\\' OR s.name LIKE ? ESCAPE '\\\\' OR dp.qualification LIKE ? ESCAPE '\\\\')",
    );
    params.push(like, like, like);
  }

  if (filters.specialty && filters.specialty.trim()) {
    conditions.push('s.slug = ?');
    params.push(filters.specialty.trim());
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const nowUtc = toMysqlUtc(new Date());

  const [rows] = await pool.query<DoctorDirectoryRow[]>(
    `SELECT dp.id AS doctor_id,
            u.id AS user_id,
            u.full_name,
            s.id AS specialty_id,
            s.name AS specialty_name,
            s.slug AS specialty_slug,
            dp.qualification,
            dp.consultation_room,
            dp.bio,
            dp.is_bookable,
            (
              SELECT MIN(sl.starts_at_utc)
              FROM appointment_slots sl
              WHERE sl.doctor_id = dp.id
                AND sl.is_open = 1
                AND sl.active_appointment_id IS NULL
                AND sl.starts_at_utc > ?
            ) AS next_available_utc
     FROM doctor_profiles dp
     JOIN users u ON u.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     ${whereClause}
     ORDER BY u.full_name ASC`,
    [nowUtc, ...params],
  );

  return rows.map((r) => ({
    id: Number(r.doctor_id),
    fullName: r.full_name,
    specialty: {
      id: Number(r.specialty_id),
      name: r.specialty_name,
      slug: r.specialty_slug,
    },
    qualification: r.qualification,
    consultationRoom: r.consultation_room,
    bio: r.bio,
    isBookable: Boolean(r.is_bookable),
    nextAvailableUtc: r.next_available_utc
      ? toUtcDate(r.next_available_utc).toISOString()
      : null,
  }));
}

export async function getDoctorById(doctorId: number) {
  const pool = getPool();
  const nowUtc = toMysqlUtc(new Date());

  const [rows] = await pool.query<DoctorDirectoryRow[]>(
    `SELECT dp.id AS doctor_id,
            u.id AS user_id,
            u.full_name,
            s.id AS specialty_id,
            s.name AS specialty_name,
            s.slug AS specialty_slug,
            dp.qualification,
            dp.consultation_room,
            dp.bio,
            dp.is_bookable,
            (
              SELECT MIN(sl.starts_at_utc)
              FROM appointment_slots sl
              WHERE sl.doctor_id = dp.id
                AND sl.is_open = 1
                AND sl.active_appointment_id IS NULL
                AND sl.starts_at_utc > ?
            ) AS next_available_utc
     FROM doctor_profiles dp
     JOIN users u ON u.id = dp.user_id
     JOIN specialties s ON s.id = dp.specialty_id
     WHERE dp.id = ? AND u.is_active = 1
     LIMIT 1`,
    [nowUtc, doctorId],
  );

  const r = rows[0];
  if (!r) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found');
  }

  return {
    id: Number(r.doctor_id),
    fullName: r.full_name,
    specialty: {
      id: Number(r.specialty_id),
      name: r.specialty_name,
      slug: r.specialty_slug,
    },
    qualification: r.qualification,
    consultationRoom: r.consultation_room,
    bio: r.bio,
    isBookable: Boolean(r.is_bookable),
    nextAvailableUtc: r.next_available_utc
      ? toUtcDate(r.next_available_utc).toISOString()
      : null,
  };
}

export async function getDoctorAvailableSlots(doctorId: number, localDate?: string) {
  const doctor = await getDoctorById(doctorId);
  const pool = getPool();
  const now = new Date();

  const targetStart = localDate
    ? clinicLocalToUtc(localDate, '00:00:00')
    : now;
  const effectiveStart = targetStart.getTime() > now.getTime() ? targetStart : now;
  const targetEnd = localDate
    ? clinicLocalToUtc(addClinicDays(localDate, 1), '00:00:00')
    : clinicLocalToUtc(addClinicDays(utcToClinicDate(now), 30), '00:00:00');

  if (!doctor.isBookable) {
    return { doctor, slots: [] };
  }

  const [rows] = await pool.query<SlotRow[]>(
    `SELECT id, doctor_id, starts_at_utc, ends_at_utc, is_open, active_appointment_id
     FROM appointment_slots
     WHERE doctor_id = ?
       AND is_open = 1
       AND active_appointment_id IS NULL
       AND starts_at_utc > ?
       AND starts_at_utc < ?
     ORDER BY starts_at_utc ASC`,
    [doctorId, toMysqlUtc(effectiveStart), toMysqlUtc(targetEnd)],
  );

  return {
    doctor,
    slots: rows.map((s) => {
      const startsAt = toUtcDate(s.starts_at_utc);
      const endsAt = toUtcDate(s.ends_at_utc);
      return {
        id: Number(s.id),
        doctorId: Number(s.doctor_id),
        startsAtUtc: startsAt.toISOString(),
        endsAtUtc: endsAt.toISOString(),
        localDate: utcToClinicDate(startsAt),
        localStartTime: utcToClinicTime(startsAt),
        localEndTime: utcToClinicTime(endsAt),
      };
    }),
  };
}

interface WeeklyAvailRow extends RowDataPacket {
  id: number;
  day_of_week: number;
  start_local_time: string;
  end_local_time: string;
  is_active: number;
}

interface ExceptionAvailRow extends RowDataPacket {
  id: number;
  exception_date: string;
  is_available: number;
  start_local_time: string | null;
  end_local_time: string | null;
  reason: string;
}

export async function getDoctorScheduleConfig(doctorId: number) {
  const pool = getPool();
  const [weekly] = await pool.query<WeeklyAvailRow[]>(
    `SELECT id, day_of_week,
            TIME_FORMAT(start_local_time, '%H:%i') AS start_local_time,
            TIME_FORMAT(end_local_time, '%H:%i') AS end_local_time,
            is_active
     FROM weekly_availability
     WHERE doctor_id = ? AND is_active = 1
     ORDER BY day_of_week ASC, start_local_time ASC`,
    [doctorId],
  );

  const [exceptions] = await pool.query<ExceptionAvailRow[]>(
    `SELECT id, DATE_FORMAT(exception_date, '%Y-%m-%d') AS exception_date,
            is_available,
            TIME_FORMAT(start_local_time, '%H:%i') AS start_local_time,
            TIME_FORMAT(end_local_time, '%H:%i') AS end_local_time,
            reason
     FROM availability_exceptions
     WHERE doctor_id = ?
     ORDER BY exception_date ASC`,
    [doctorId],
  );

  return {
    weeklyHours: weekly.map((w) => ({
      id: Number(w.id),
      dayOfWeek: Number(w.day_of_week),
      startLocalTime: w.start_local_time,
      endLocalTime: w.end_local_time,
    })),
    exceptions: exceptions.map((e) => ({
      id: Number(e.id),
      exceptionDate: e.exception_date,
      isAvailable: Boolean(e.is_available),
      startLocalTime: e.start_local_time,
      endLocalTime: e.end_local_time,
      reason: e.reason,
    })),
  };
}

export async function replaceWeeklyAvailability(
  doctorId: number,
  windows: Array<{ dayOfWeek: number; startLocalTime: string; endLocalTime: string }>,
) {
  return withTransaction(async (conn) => {
    const [docRows] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM doctor_profiles WHERE id = ? FOR UPDATE',
      [doctorId],
    );
    if (docRows.length === 0) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found');
    }

    await conn.query('DELETE FROM weekly_availability WHERE doctor_id = ?', [doctorId]);

    for (const w of windows) {
      await conn.query(
        `INSERT INTO weekly_availability (doctor_id, day_of_week, start_local_time, end_local_time, is_active)
         VALUES (?, ?, ?, ?, 1)`,
        [doctorId, w.dayOfWeek, `${w.startLocalTime}:00`, `${w.endLocalTime}:00`],
      );
    }

    const summary = await regenerateDoctorSlotsInTx(conn, doctorId, {
      rejectOnBookingConflict: true,
    });
    return summary;
  });
}

export async function upsertAvailabilityException(
  doctorId: number,
  input: {
    exceptionDate: string;
    isAvailable: boolean;
    startLocalTime?: string | null;
    endLocalTime?: string | null;
    reason?: string;
  },
) {
  return withTransaction(async (conn) => {
    const [docRows] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM doctor_profiles WHERE id = ? FOR UPDATE',
      [doctorId],
    );
    if (docRows.length === 0) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found');
    }

    const startSql = input.isAvailable && input.startLocalTime ? `${input.startLocalTime}:00` : null;
    const endSql = input.isAvailable && input.endLocalTime ? `${input.endLocalTime}:00` : null;

    await conn.query(
      `INSERT INTO availability_exceptions (doctor_id, exception_date, is_available, start_local_time, end_local_time, reason)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         is_available = VALUES(is_available),
         start_local_time = VALUES(start_local_time),
         end_local_time = VALUES(end_local_time),
         reason = VALUES(reason)`,
      [
        doctorId,
        input.exceptionDate,
        input.isAvailable ? 1 : 0,
        startSql,
        endSql,
        input.reason?.trim() ?? '',
      ],
    );

    return regenerateDoctorSlotsInTx(conn, doctorId, {
      rejectOnBookingConflict: true,
    });
  });
}

export async function deleteAvailabilityException(doctorId: number, exceptionId: number) {
  return withTransaction(async (conn) => {
    const [docRows] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM doctor_profiles WHERE id = ? FOR UPDATE',
      [doctorId],
    );
    if (docRows.length === 0) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found');
    }

    const [delRes] = await conn.query(
      'DELETE FROM availability_exceptions WHERE id = ? AND doctor_id = ?',
      [exceptionId, doctorId],
    );
    const affected = (delRes as { affectedRows: number }).affectedRows;
    if (affected === 0) {
      throw new AppError(404, 'EXCEPTION_NOT_FOUND', 'Availability exception not found');
    }

    return regenerateDoctorSlotsInTx(conn, doctorId, {
      rejectOnBookingConflict: true,
    });
  });
}
