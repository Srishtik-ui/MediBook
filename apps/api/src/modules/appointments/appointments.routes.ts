import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { isValidClinicDate, utcToClinicDate } from '../../lib/time.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { bookingRateLimiter } from '../../middleware/rateLimit.js';
import {
  bookAppointment,
  cancelAppointment,
  listDoctorAgenda,
  listPatientAppointments,
  markAppointmentOutcome,
  rescheduleAppointment,
} from './appointments.service.js';

const bookSchema = z
  .object({
    slotId: z.number().int().positive(),
    reason: z.string().max(500).optional(),
    paymentMethod: z.enum(['UPI', 'CARD', 'NETBANKING', 'PAY_AT_CLINIC']).optional(),
  })
  .strict();

const rescheduleSchema = z
  .object({
    newSlotId: z.number().int().positive(),
    reason: z.string().max(500).optional(),
  })
  .strict();

const cancelSchema = z
  .object({
    reason: z.string().max(500).optional(),
  })
  .strict();

const outcomeSchema = z
  .object({
    outcome: z.enum(['COMPLETED', 'NO_SHOW']),
  })
  .strict();

export const appointmentsRouter = Router();

appointmentsRouter.use(requireAuth);

appointmentsRouter.get('/mine', requireRole('PATIENT'), async (req, res, next) => {
  try {
    const appointments = await listPatientAppointments(req.auth!.userId);
    res.json({ appointments });
  } catch (err) {
    next(err);
  }
});

appointmentsRouter.post('/', requireRole('PATIENT'), bookingRateLimiter, async (req, res, next) => {
  try {
    const idempotencyKey = req.get('idempotency-key')?.trim();
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    }
    const body = bookSchema.parse(req.body);
    const result = await bookAppointment({
      patientId: req.auth!.userId,
      slotId: body.slotId,
      reason: body.reason,
      paymentMethod: body.paymentMethod,
      idempotencyKey,
    });
    res.status(result.statusCode).json(result.body);
  } catch (err) {
    next(err);
  }
});

appointmentsRouter.post('/:appointmentId/reschedule', requireRole('PATIENT'), bookingRateLimiter, async (req, res, next) => {
  try {
    const appointmentId = Number(req.params.appointmentId);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      throw new AppError(400, 'INVALID_APPOINTMENT_ID', 'Invalid appointment ID');
    }
    const idempotencyKey = req.get('idempotency-key')?.trim();
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    }
    const body = rescheduleSchema.parse(req.body);
    const result = await rescheduleAppointment({
      appointmentId,
      patientId: req.auth!.userId,
      newSlotId: body.newSlotId,
      reason: body.reason,
      idempotencyKey,
    });
    res.status(result.statusCode).json(result.body);
  } catch (err) {
    next(err);
  }
});

appointmentsRouter.post('/:appointmentId/cancel', requireRole('PATIENT', 'ADMIN'), bookingRateLimiter, async (req, res, next) => {
  try {
    const appointmentId = Number(req.params.appointmentId);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      throw new AppError(400, 'INVALID_APPOINTMENT_ID', 'Invalid appointment ID');
    }
    const body = cancelSchema.parse(req.body ?? {});
    const appointment = await cancelAppointment({
      appointmentId,
      actor: req.auth!,
      reason: body.reason,
    });
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

appointmentsRouter.get('/doctor/agenda', requireRole('DOCTOR'), async (req, res, next) => {
  try {
    const doctorId = req.auth!.doctorId;
    if (!doctorId) {
      throw new AppError(403, 'DOCTOR_PROFILE_MISSING', 'Doctor profile not found');
    }
    const date = req.query.date
      ? z.string().refine(isValidClinicDate, 'Invalid calendar date').parse(req.query.date)
      : utcToClinicDate(new Date());
    const appointments = await listDoctorAgenda(doctorId, date);
    res.json({ date, appointments });
  } catch (err) {
    next(err);
  }
});

appointmentsRouter.post('/:appointmentId/outcome', requireRole('DOCTOR'), async (req, res, next) => {
  try {
    const appointmentId = Number(req.params.appointmentId);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      throw new AppError(400, 'INVALID_APPOINTMENT_ID', 'Invalid appointment ID');
    }
    const doctorId = req.auth!.doctorId;
    if (!doctorId) {
      throw new AppError(403, 'DOCTOR_PROFILE_MISSING', 'Doctor profile not found');
    }
    const body = outcomeSchema.parse(req.body);
    const appointment = await markAppointmentOutcome({
      appointmentId,
      doctorId,
      actorUserId: req.auth!.userId,
      outcome: body.outcome,
    });
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});
