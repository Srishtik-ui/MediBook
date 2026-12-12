import { Router, type Response } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { requireValidOrigin } from '../../middleware/originCheck.js';
import {
  invitationRateLimiter,
  loginRateLimiter,
  refreshRateLimiter,
} from '../../middleware/rateLimit.js';
import {
  acceptDoctorInvitation,
  getUserProfile,
  loginUser,
  logoutSession,
  refreshAuthSession,
  registerPatient,
  validateDoctorInvitation,
} from './auth.service.js';

export const REFRESH_COOKIE_NAME = 'medibook_refresh';

function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.COOKIE_SECURE || env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.COOKIE_SECURE || env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api/v1/auth',
  });
}

const strongPassword = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128)
  .refine((v) => v.trim().length >= 8, 'Password cannot be blank whitespace');

const registerSchema = z
  .object({
    email: z.string().email().max(255),
    password: strongPassword,
    fullName: z.string().trim().min(2).max(150),
    phone: z.string().trim().min(10, 'Phone number is required').max(30),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().email().max(255),
    password: z.string().min(1).max(128),
  })
  .strict();

const acceptInviteSchema = z
  .object({
    token: z.string().min(10).max(256),
    password: strongPassword,
    phone: z.string().trim().max(30).optional(),
    bio: z.string().trim().max(1000).optional(),
  })
  .strict();

export const authRouter = Router();

authRouter.post('/register', loginRateLimiter, requireValidOrigin, async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const result = await registerPatient(body);
    setRefreshCookie(res, result.refreshToken);
    res.status(201).json({
      accessToken: result.accessToken,
      user: result.user,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', loginRateLimiter, requireValidOrigin, async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const result = await loginUser(body);
    setRefreshCookie(res, result.refreshToken);
    res.json({
      accessToken: result.accessToken,
      user: result.user,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', refreshRateLimiter, requireValidOrigin, async (req, res, next) => {
  try {
    const rawRefresh = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    if (!rawRefresh) {
      throw new AppError(401, 'MISSING_REFRESH_TOKEN', 'Refresh session not found');
    }
    const result = await refreshAuthSession(rawRefresh);
    setRefreshCookie(res, result.refreshToken);
    res.json({
      accessToken: result.accessToken,
      user: result.user,
    });
  } catch (err) {
    clearRefreshCookie(res);
    next(err);
  }
});

authRouter.post('/logout', requireValidOrigin, async (req, res, next) => {
  try {
    const rawRefresh = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    await logoutSession(rawRefresh);
    clearRefreshCookie(res);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await getUserProfile(req.auth!.userId);
    res.json({ user });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/invitations/validate', invitationRateLimiter, async (req, res, next) => {
  try {
    const token = z.string().min(10).parse(req.query.token);
    const invitation = await validateDoctorInvitation(token);
    res.json({ invitation });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/invitations/accept', invitationRateLimiter, requireValidOrigin, async (req, res, next) => {
  try {
    const body = acceptInviteSchema.parse(req.body);
    const result = await acceptDoctorInvitation(body);
    setRefreshCookie(res, result.refreshToken);
    res.status(201).json({
      accessToken: result.accessToken,
      user: result.user,
    });
  } catch (err) {
    next(err);
  }
});
