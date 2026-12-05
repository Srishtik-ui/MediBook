import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

export function getAllowedOrigins(): Set<string> {
  const origins = new Set([new URL(env.APP_ORIGIN).origin]);

  if (process.env.VERCEL === '1') {
    for (const host of [
      process.env.VERCEL_URL,
      process.env.VERCEL_BRANCH_URL,
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
    ]) {
      if (!host) continue;
      try {
        origins.add(new URL(`https://${host.replace(/^https?:\/\//, '')}`).origin);
      } catch {
        // Ignore malformed platform host value
      }
    }
  }

  return origins;
}

/**
 * Validates Origin / Referer for cookie-authenticated mutations to prevent CSRF.
 */
export function requireValidOrigin(req: Request, _res: Response, next: NextFunction): void {
  const allowedOrigins = getAllowedOrigins();
  const originHeader = req.get('origin');
  const refererHeader = req.get('referer');

  if (originHeader) {
    try {
      const origin = new URL(originHeader).origin;
      if (!allowedOrigins.has(origin)) {
        return next(new AppError(403, 'INVALID_ORIGIN', 'Request origin is not allowed'));
      }
      return next();
    } catch {
      return next(new AppError(403, 'INVALID_ORIGIN', 'Malformed Origin header'));
    }
  }

  if (refererHeader) {
    try {
      const refererOrigin = new URL(refererHeader).origin;
      if (!allowedOrigins.has(refererOrigin)) {
        return next(new AppError(403, 'INVALID_ORIGIN', 'Request referer is not allowed'));
      }
      return next();
    } catch {
      return next(new AppError(403, 'INVALID_ORIGIN', 'Malformed Referer header'));
    }
  }

  // In test environment allow requests without Origin unless explicitly testing CSRF
  if (env.NODE_ENV === 'test') {
    return next();
  }

  return next(new AppError(403, 'INVALID_ORIGIN', 'Missing Origin header for cookie mutation'));
}
