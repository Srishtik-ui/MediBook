import { describe, expect, it } from 'vitest';
import {
  addClinicDays,
  clinicLocalToUtc,
  getClinicDayOfWeek,
  utcToClinicDate,
  utcToClinicTime,
} from '../lib/time.js';

describe('Asia/Kolkata time helpers', () => {
  it('converts clinic local date & time to UTC (+05:30 offset)', () => {
    const utc = clinicLocalToUtc('2026-12-07', '09:00:00');
    expect(utc.toISOString()).toBe('2026-12-07T03:30:00.000Z');
    expect(utcToClinicDate(utc)).toBe('2026-12-07');
    expect(utcToClinicTime(utc)).toBe('09:00');
  });

  it('handles midnight crossover between UTC and Asia/Kolkata', () => {
    // 02:00 IST on Dec 8 is 20:30 UTC on Dec 7
    const utc = clinicLocalToUtc('2026-12-08', '02:00:00');
    expect(utc.toISOString()).toBe('2026-12-07T20:30:00.000Z');
    expect(utcToClinicDate(utc)).toBe('2026-12-08');
    expect(utcToClinicTime(utc)).toBe('02:00');
  });

  it('adds clinic days and computes day of week accurately', () => {
    expect(addClinicDays('2026-12-31', 1)).toBe('2027-01-01');
    // 2026-12-07 is Monday (1)
    expect(getClinicDayOfWeek('2026-12-07')).toBe(1);
  });
});
