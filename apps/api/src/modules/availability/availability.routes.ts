import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { isValidClinicDate, timeStringToMinutes } from '../../lib/time.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import {
  deleteAvailabilityException,
  getDoctorScheduleConfig,
  replaceWeeklyAvailability,
  upsertAvailabilityException,
} from '../doctors/doctors.service.js';

const timeRegex = /^([01]\d|2[0-3]):(00|30)$/;

const weeklyWindowSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    startLocalTime: z.string().regex(timeRegex, 'Use 30-minute increments (HH:00 or HH:30)'),
    endLocalTime: z.string().regex(timeRegex, 'Use 30-minute increments (HH:00 or HH:30)'),
  })
  .strict()
  .refine((w) => timeStringToMinutes(w.endLocalTime) > timeStringToMinutes(w.startLocalTime), {
    message: 'endLocalTime must be after startLocalTime',
  });

const updateWeeklySchema = z
  .object({
    windows: z.array(weeklyWindowSchema).max(28),
  })
  .strict();

const exceptionSchema = z
  .object({
    exceptionDate: z.string().refine(isValidClinicDate, 'Invalid calendar date'),
    isAvailable: z.boolean(),
    startLocalTime: z.string().regex(timeRegex).nullable().optional(),
    endLocalTime: z.string().regex(timeRegex).nullable().optional(),
    reason: z.string().trim().max(255).optional(),
  })
  .strict()
  .refine(
    (e) => {
      if (!e.isAvailable) return true;
      if (!e.startLocalTime || !e.endLocalTime) return false;
      return timeStringToMinutes(e.endLocalTime) > timeStringToMinutes(e.startLocalTime);
    },
    { message: 'Available exceptions require valid startLocalTime and endLocalTime' },
  );

export const availabilityRouter = Router();

availabilityRouter.use(requireAuth, requireRole('DOCTOR'));

availabilityRouter.get('/me', async (req, res, next) => {
  try {
    const doctorId = req.auth!.doctorId;
    if (!doctorId) {
      throw new AppError(403, 'DOCTOR_PROFILE_MISSING', 'Doctor profile not found');
    }
    const schedule = await getDoctorScheduleConfig(doctorId);
    res.json(schedule);
  } catch (err) {
    next(err);
  }
});

availabilityRouter.put('/me/weekly', async (req, res, next) => {
  try {
    const doctorId = req.auth!.doctorId;
    if (!doctorId) {
      throw new AppError(403, 'DOCTOR_PROFILE_MISSING', 'Doctor profile not found');
    }
    const body = updateWeeklySchema.parse(req.body);
    const result = await replaceWeeklyAvailability(doctorId, body.windows);
    res.json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

availabilityRouter.post('/me/exceptions', async (req, res, next) => {
  try {
    const doctorId = req.auth!.doctorId;
    if (!doctorId) {
      throw new AppError(403, 'DOCTOR_PROFILE_MISSING', 'Doctor profile not found');
    }
    const body = exceptionSchema.parse(req.body);
    const result = await upsertAvailabilityException(doctorId, body);
    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

availabilityRouter.delete('/me/exceptions/:exceptionId', async (req, res, next) => {
  try {
    const doctorId = req.auth!.doctorId;
    if (!doctorId) {
      throw new AppError(403, 'DOCTOR_PROFILE_MISSING', 'Doctor profile not found');
    }
    const exceptionId = Number(req.params.exceptionId);
    if (!Number.isInteger(exceptionId) || exceptionId <= 0) {
      throw new AppError(400, 'INVALID_EXCEPTION_ID', 'Invalid exception ID');
    }
    const result = await deleteAvailabilityException(doctorId, exceptionId);
    res.json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});
