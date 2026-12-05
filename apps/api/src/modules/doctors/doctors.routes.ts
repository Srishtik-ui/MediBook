import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { isValidClinicDate } from '../../lib/time.js';
import { searchRateLimiter } from '../../middleware/rateLimit.js';
import {
  getDoctorAvailableSlots,
  getDoctorById,
  listSpecialties,
  searchDoctors,
} from './doctors.service.js';

const searchQuerySchema = z.object({
  q: z.string().max(100).optional(),
  specialty: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .max(100)
    .optional()
    .or(z.literal('')),
});

export const doctorsRouter = Router();

doctorsRouter.get('/specialties', searchRateLimiter, async (_req, res, next) => {
  try {
    const specialties = await listSpecialties();
    res.json({ specialties });
  } catch (err) {
    next(err);
  }
});

doctorsRouter.get('/', searchRateLimiter, async (req, res, next) => {
  try {
    const query = searchQuerySchema.parse({
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      specialty: typeof req.query.specialty === 'string' ? req.query.specialty : undefined,
    });
    const doctors = await searchDoctors({
      q: query.q,
      specialty: query.specialty || undefined,
    });
    res.json({ doctors });
  } catch (err) {
    next(err);
  }
});

doctorsRouter.get('/:doctorId', searchRateLimiter, async (req, res, next) => {
  try {
    const doctorId = Number(req.params.doctorId);
    if (!Number.isInteger(doctorId) || doctorId <= 0) {
      throw new AppError(400, 'INVALID_DOCTOR_ID', 'Invalid doctor ID');
    }
    const doctor = await getDoctorById(doctorId);
    res.json({ doctor });
  } catch (err) {
    next(err);
  }
});

doctorsRouter.get('/:doctorId/slots', searchRateLimiter, async (req, res, next) => {
  try {
    const doctorId = Number(req.params.doctorId);
    if (!Number.isInteger(doctorId) || doctorId <= 0) {
      throw new AppError(400, 'INVALID_DOCTOR_ID', 'Invalid doctor ID');
    }
    const date = req.query.date
      ? z.string().refine(isValidClinicDate, 'Invalid calendar date').parse(req.query.date)
      : undefined;
    const data = await getDoctorAvailableSlots(doctorId, date);
    res.json(data);
  } catch (err) {
    next(err);
  }
});
