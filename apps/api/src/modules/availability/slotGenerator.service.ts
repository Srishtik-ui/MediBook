import { env } from '../../config/env.js';
import { getPool, withTransaction, type DbQueryClient } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import {
  addClinicDays,
  clinicLocalToUtc,
  getClinicDayOfWeek,
  SLOT_DURATION_MINUTES,
  SLOT_DURATION_MS,
  timeStringToMinutes,
  toMysqlUtc,
  toUtcDate,
  utcToClinicDate,
} from '../../lib/time.js';

interface WeeklyRow {
  day_of_week: number;
  start_local_time: string;
  end_local_time: string;
}

interface ExceptionRow {
  exception_date: Date | string;
  is_available: number;
  start_local_time: string | null;
  end_local_time: string | null;
}

interface SlotRow {
  id: number | string;
  starts_at_utc: Date | string;
  is_open: number;
  active_appointment_id: number | string | null;
}

interface ConflictApptRow {
  id: number | string;
  starts_at_utc: Date | string;
  ends_at_utc: Date | string;
  patient_name: string;
  status: string;
}

function formatDateOnly(val: Date | string): string {
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  return String(val).slice(0, 10);
}

function minutesToTimeStr(mins: number): string {
  const hh = String(Math.floor(mins / 60)).padStart(2, '0');
  const mm = String(mins % 60).padStart(2, '0');
  return `${hh}:${mm}:00`;
}

/**
 * Regenerates the rolling 30-day slot window for a single doctor inside an existing transaction.
 * Caller MUST hold `SELECT ... FROM doctor_profiles WHERE id = $1 FOR UPDATE`.
 */
export async function regenerateDoctorSlotsInTx(
  client: DbQueryClient,
  doctorId: number,
  options: { horizonDays?: number; rejectOnBookingConflict?: boolean } = {},
): Promise<{ openedCount: number; closedCount: number }> {
  const horizonDays = options.horizonDays ?? env.SLOT_HORIZON_DAYS;
  const rejectOnBookingConflict = options.rejectOnBookingConflict ?? true;

  const now = new Date();
  const todayLocal = utcToClinicDate(now);
  const windowStartUtc = clinicLocalToUtc(todayLocal, '00:00:00');
  const windowEndDate = addClinicDays(todayLocal, horizonDays);
  const windowEndUtc = clinicLocalToUtc(windowEndDate, '00:00:00');

  const { rows: weeklyRows } = await client.query<WeeklyRow>(
    `SELECT day_of_week, TO_CHAR(start_local_time, 'HH24:MI:SS') AS start_local_time,
            TO_CHAR(end_local_time, 'HH24:MI:SS') AS end_local_time
     FROM weekly_availability
     WHERE doctor_id = $1 AND is_active = 1
     ORDER BY day_of_week ASC, start_local_time ASC`,
    [doctorId],
  );

  const { rows: exceptionRows } = await client.query<ExceptionRow>(
    `SELECT TO_CHAR(exception_date, 'YYYY-MM-DD') AS exception_date,
            is_available,
            TO_CHAR(start_local_time, 'HH24:MI:SS') AS start_local_time,
            TO_CHAR(end_local_time, 'HH24:MI:SS') AS end_local_time
     FROM availability_exceptions
     WHERE doctor_id = $1 AND exception_date >= $2 AND exception_date < $3`,
    [doctorId, todayLocal, windowEndDate],
  );

  const exceptionsByDate = new Map<string, ExceptionRow>();
  for (const ex of exceptionRows) {
    exceptionsByDate.set(formatDateOnly(ex.exception_date), ex);
  }

  const weeklyByDay = new Map<number, WeeklyRow[]>();
  for (const w of weeklyRows) {
    const list = weeklyByDay.get(Number(w.day_of_week)) ?? [];
    list.push(w);
    weeklyByDay.set(Number(w.day_of_week), list);
  }

  // Build desired slot start UTC timestamps (in ms)
  const desiredSlots = new Map<number, { startsAt: Date; endsAt: Date }>();
  for (let offset = 0; offset < horizonDays; offset++) {
    const localDate = addClinicDays(todayLocal, offset);
    const exception = exceptionsByDate.get(localDate);

    let windows: Array<{ start: string; end: string }> = [];
    if (exception) {
      if (exception.is_available && exception.start_local_time && exception.end_local_time) {
        windows = [{ start: exception.start_local_time, end: exception.end_local_time }];
      } else {
        windows = [];
      }
    } else {
      const dow = getClinicDayOfWeek(localDate);
      const dayWindows = weeklyByDay.get(dow) ?? [];
      windows = dayWindows.map((w) => ({
        start: w.start_local_time,
        end: w.end_local_time,
      }));
    }

    for (const win of windows) {
      const startMin = timeStringToMinutes(win.start);
      const endMin = timeStringToMinutes(win.end);
      for (let m = startMin; m + SLOT_DURATION_MINUTES <= endMin; m += SLOT_DURATION_MINUTES) {
        const startsAt = clinicLocalToUtc(localDate, minutesToTimeStr(m));
        const endsAt = new Date(startsAt.getTime() + SLOT_DURATION_MS);
        desiredSlots.set(startsAt.getTime(), { startsAt, endsAt });
      }
    }
  }

  // Lock existing slots in the window in ascending ID order
  const { rows: existingSlots } = await client.query<SlotRow>(
    `SELECT id, starts_at_utc, is_open, active_appointment_id
     FROM appointment_slots
     WHERE doctor_id = $1 AND starts_at_utc >= $2 AND starts_at_utc < $3
     ORDER BY id ASC
     FOR UPDATE`,
    [doctorId, toMysqlUtc(windowStartUtc), toMysqlUtc(windowEndUtc)],
  );

  const conflictingSlotIds: number[] = [];
  const slotsToClose: number[] = [];

  for (const slot of existingSlots) {
    const startMs = toUtcDate(slot.starts_at_utc).getTime();
    const isDesired = desiredSlots.has(startMs);
    if (!isDesired) {
      if (slot.active_appointment_id !== null && startMs > now.getTime()) {
        conflictingSlotIds.push(Number(slot.id));
      } else if (slot.is_open && slot.active_appointment_id === null) {
        slotsToClose.push(Number(slot.id));
      }
    }
  }

  if (rejectOnBookingConflict && conflictingSlotIds.length > 0) {
    const { rows: conflicts } = await client.query<ConflictApptRow>(
      `SELECT a.id, a.starts_at_utc, a.ends_at_utc, u.full_name AS patient_name, a.status
       FROM appointments a
       JOIN users u ON u.id = a.patient_id
       WHERE a.slot_id = ANY($1::bigint[]) AND a.status = 'CONFIRMED'
       ORDER BY a.starts_at_utc ASC`,
      [conflictingSlotIds],
    );

    if (conflicts.length > 0) {
      throw new AppError(
        409,
        'SCHEDULE_CONFLICT',
        'Schedule change conflicts with existing confirmed appointments',
        {
          affectedBookings: conflicts.map((c) => ({
            appointmentId: Number(c.id),
            startsAtUtc: toUtcDate(c.starts_at_utc).toISOString(),
            endsAtUtc: toUtcDate(c.ends_at_utc).toISOString(),
            patientName: c.patient_name,
            status: c.status,
          })),
        },
      );
    }
  }

  let closedCount = 0;
  if (slotsToClose.length > 0) {
    await client.query(
      'UPDATE appointment_slots SET is_open = 0 WHERE id = ANY($1::bigint[]) AND active_appointment_id IS NULL',
      [slotsToClose],
    );
    closedCount = slotsToClose.length;
  }

  let openedCount = 0;
  const desiredValues = Array.from(desiredSlots.values());
  if (desiredValues.length > 0) {
    const chunkSize = 200;
    for (let i = 0; i < desiredValues.length; i += chunkSize) {
      const chunk = desiredValues.slice(i, i + chunkSize);
      const placeholders = chunk
        .map((_, idx) => {
          const base = idx * 3;
          return `($${base + 1}, $${base + 2}, $${base + 3}, 1, NULL)`;
        })
        .join(', ');
      const params: unknown[] = [];
      for (const s of chunk) {
        params.push(doctorId, toMysqlUtc(s.startsAt), toMysqlUtc(s.endsAt));
      }
      await client.query(
        `INSERT INTO appointment_slots (doctor_id, starts_at_utc, ends_at_utc, is_open, active_appointment_id)
         VALUES ${placeholders}
         ON CONFLICT (doctor_id, starts_at_utc) DO UPDATE SET
           is_open = 1,
           ends_at_utc = EXCLUDED.ends_at_utc,
           updated_at = NOW()`,
        params,
      );
      openedCount += chunk.length;
    }
  }

  return { openedCount, closedCount };
}

/**
 * Refreshes the rolling 30-day slot window for all active doctors.
 */
export async function refreshAllDoctorsSlots(): Promise<number> {
  const pool = getPool();
  const { rows: docs } = await pool.query<{ id: string }>(
    'SELECT id FROM doctor_profiles ORDER BY id ASC',
  );

  for (const doc of docs) {
    const doctorId = Number(doc.id);
    await withTransaction(async (client) => {
      await client.query('SELECT id FROM doctor_profiles WHERE id = $1 FOR UPDATE', [doctorId]);
      await regenerateDoctorSlotsInTx(client, doctorId, { rejectOnBookingConflict: false });
    });
  }

  return docs.length;
}
