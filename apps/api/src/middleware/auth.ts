import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { RowDataPacket } from 'mysql2/promise';
import { env } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { toUtcDate } from '../lib/time.js';

export type UserRole = 'PATIENT' | 'DOCTOR' | 'ADMIN';

export interface AuthUser {
  userId: number;
  role: UserRole;
  doctorId: number | null;
  sessionId: number;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthUser;
  }
}

interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  doctorId: number | null;
  sid: number;
}

const JWT_ISSUER = 'medibook-api';
const JWT_AUDIENCE = 'medibook-web';

export function signAccessToken(user: AuthUser): string {
  return jwt.sign(
    {
      role: user.role,
      doctorId: user.doctorId,
      sid: user.sessionId,
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      subject: String(user.userId),
      expiresIn: env.JWT_ACCESS_TTL_SECONDS,
    },
  );
}

export function verifyAccessToken(token: string): AuthUser {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }) as AccessTokenPayload;
    const userId = Number(decoded.sub);
    const sessionId = Number(decoded.sid);
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(sessionId) || sessionId <= 0) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid access token');
    }
    return {
      userId,
      role: decoded.role,
      doctorId: decoded.doctorId ?? null,
      sessionId,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired access token');
  }
}

interface ActiveSessionRow extends RowDataPacket {
  role: UserRole;
  is_active: number;
  doctor_id: number | null;
  expires_at: Date | string;
  revoked_at: Date | string | null;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const authHeader = req.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
  }

  let claims: AuthUser;
  try {
    claims = verifyAccessToken(token);
  } catch (err) {
    return next(err);
  }

  const pool = getPool();
  pool
    .query<ActiveSessionRow[]>(
      `SELECT u.role, u.is_active, dp.id AS doctor_id, rs.expires_at, rs.revoked_at
       FROM users u
       JOIN refresh_sessions rs ON rs.id = ? AND rs.user_id = u.id
       LEFT JOIN doctor_profiles dp ON dp.user_id = u.id
       WHERE u.id = ?
       LIMIT 1`,
      [claims.sessionId, claims.userId],
    )
    .then(([rows]) => {
      const row = rows[0];
      if (
        !row ||
        !row.is_active ||
        row.revoked_at !== null ||
        toUtcDate(row.expires_at).getTime() <= Date.now()
      ) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Session is inactive or revoked'));
      }
      const currentDoctorId = row.doctor_id ? Number(row.doctor_id) : null;
      if (row.role !== claims.role || currentDoctorId !== claims.doctorId) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Account permissions changed; please sign in again'));
      }
      req.auth = {
        userId: claims.userId,
        role: row.role,
        doctorId: currentDoctorId,
        sessionId: claims.sessionId,
      };
      next();
    })
    .catch(next);
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
    }
    if (!roles.includes(req.auth.role)) {
      return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action'));
    }
    next();
  };
}
