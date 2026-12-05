// Asia/Kolkata is fixed at UTC+05:30 (no daylight saving transitions).
export const CLINIC_TIMEZONE = 'Asia/Kolkata';
export const IST_OFFSET_MINUTES = 330;
export const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;
export const SLOT_DURATION_MINUTES = 30;
export const SLOT_DURATION_MS = SLOT_DURATION_MINUTES * 60 * 1000;

/**
 * Converts a local clinic date (YYYY-MM-DD) and wall-clock time (HH:MM or HH:MM:SS)
 * in Asia/Kolkata to a UTC Date.
 */
export function clinicLocalToUtc(localDate: string, localTime: string): Date {
  const [yStr, mStr, dStr] = localDate.split('-');
  const [hhStr, mmStr, ssStr = '00'] = localTime.split(':');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const hour = Number(hhStr);
  const minute = Number(mmStr);
  const second = Number(ssStr);

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0) - IST_OFFSET_MS;
  return new Date(utcMs);
}

/**
 * Formats a UTC Date as a clinic local date string (YYYY-MM-DD) in Asia/Kolkata.
 */
export function utcToClinicDate(date: Date): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Formats a UTC Date as a clinic local time string (HH:MM) in Asia/Kolkata.
 */
export function utcToClinicTime(date: Date): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Returns the day of week (0=Sunday .. 6=Saturday) for a clinic local date (YYYY-MM-DD).
 */
export function getClinicDayOfWeek(localDate: string): number {
  const [yStr, mStr, dStr] = localDate.split('-');
  const d = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr)));
  return d.getUTCDay();
}

/**
 * Adds N days to a clinic local date (YYYY-MM-DD).
 */
export function addClinicDays(localDate: string, days: number): string {
  const [yStr, mStr, dStr] = localDate.split('-');
  const d = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr) + days));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Formats a UTC Date for human-readable clinic display (Asia/Kolkata).
 */
export function formatClinicDateTime(date: Date): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: CLINIC_TIMEZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: true,
  }).format(date);
}

/**
 * Parses a MySQL DATETIME(3) string or Date object as UTC Date.
 */
export function toUtcDate(value: Date | string): Date {
  if (value instanceof Date) return value;
  // If string lacks timezone, treat as UTC
  const iso = value.includes('T') ? value : value.replace(' ', 'T');
  return new Date(iso.endsWith('Z') ? iso : `${iso}Z`);
}

/**
 * Formats a Date to MySQL DATETIME(3) string in UTC.
 */
export function toMysqlUtc(date: Date): string {
  return date.toISOString().slice(0, 23).replace('T', ' ');
}

export function timeStringToMinutes(timeStr: string): number {
  const [hh, mm] = timeStr.split(':').map(Number);
  return (hh ?? 0) * 60 + (mm ?? 0);
}

/**
 * Validates that a YYYY-MM-DD string represents an actual calendar date.
 */
export function isValidClinicDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}
