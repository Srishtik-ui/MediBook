import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { isValidClinicDate } from '../../lib/time.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { invitationRateLimiter } from '../../middleware/rateLimit.js';
import { cancelAppointment } from '../appointments/appointments.service.js';
import { searchDoctors } from '../doctors/doctors.service.js';
import {
  inviteDoctor,
  listClinicAppointments,
  listDoctorInvitations,
  updateDoctorProfile,
} from './admin.service.js';

const inviteDoctorSchema = z
  .object({
    email: z.string().email().max(255),
    fullName: z.string().trim().min(2).max(150),
    specialtyId: z.number().int().positive(),
    qualification: z.string().trim().max(200).default(''),
    consultationRoom: z.string().trim().max(50).default(''),
    consultationFeeInr: z.literal(500, { message: 'Every consultation must charge ₹500' }).optional(),
  })
  .strict();

const updateDoctorSchema = z
  .object({
    specialtyId: z.number().int().positive().optional(),
    qualification: z.string().trim().max(200).optional(),
    consultationRoom: z.string().trim().max(50).optional(),
    consultationFeeInr: z.literal(500, { message: 'Every consultation must charge ₹500' }).optional(),
    bio: z.string().trim().max(1000).nullable().optional(),
    isBookable: z.boolean().optional(),
  })
  .strict();

const cancelSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const adminRouter = Router();

adminRouter.use(requireAuth, requireRole('ADMIN'));

adminRouter.get('/doctors', async (_req, res, next) => {
  try {
    const [doctors, invitations] = await Promise.all([
      searchDoctors({ includeUnbookable: true }),
      listDoctorInvitations(),
    ]);
    res.json({ doctors, invitations });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/doctors/invite', invitationRateLimiter, async (req, res, next) => {
  try {
    const body = inviteDoctorSchema.parse(req.body);
    const invitation = await inviteDoctor({
      adminUserId: req.auth!.userId,
      ...body,
    });
    logger.info('Admin invited doctor', {
      adminUserId: req.auth!.userId,
      invitationId: invitation.invitationId,
    });
    res.status(201).json({ invitation });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/doctors/:doctorId', async (req, res, next) => {
  try {
    const doctorId = Number(req.params.doctorId);
    if (!Number.isInteger(doctorId) || doctorId <= 0) {
      throw new AppError(400, 'INVALID_DOCTOR_ID', 'Invalid doctor ID');
    }
    const body = updateDoctorSchema.parse(req.body);
    const doctor = await updateDoctorProfile(doctorId, body);
    logger.info('Admin updated doctor profile', {
      adminUserId: req.auth!.userId,
      doctorId,
    });
    res.json({ doctor });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/appointments', async (req, res, next) => {
  try {
    const date = req.query.date
      ? z.string().refine(isValidClinicDate, 'Invalid calendar date').parse(req.query.date)
      : undefined;
    const doctorId = req.query.doctorId
      ? z.coerce.number().int().positive().parse(req.query.doctorId)
      : undefined;
    const status = req.query.status
      ? z.enum(['CONFIRMED', 'CANCELLED', 'RESCHEDULED', 'COMPLETED', 'NO_SHOW']).parse(req.query.status)
      : undefined;

    const appointments = await listClinicAppointments({ date, doctorId, status });
    res.json({ appointments });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/appointments/:appointmentId/cancel', async (req, res, next) => {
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
    logger.info('Admin cancelled appointment', {
      adminUserId: req.auth!.userId,
      appointmentId,
    });
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});
