import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { isAppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (isAppError(err)) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload',
        details: err.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      },
    });
    return;
  }

  const dbErr = err as { code?: string; message?: string };
  if (dbErr?.code === '23505' || dbErr?.code === 'ER_DUP_ENTRY') {
    res.status(409).json({
      error: {
        code: 'CONFLICT',
        message: 'Resource already exists or conflicts with an existing record',
      },
    });
    return;
  }

  if (
    dbErr?.code === '40P01' ||
    dbErr?.code === '40001' ||
    dbErr?.code === '55P03' ||
    dbErr?.code === 'ER_LOCK_DEADLOCK' ||
    dbErr?.code === 'ER_LOCK_WAIT_TIMEOUT'
  ) {
    res.status(409).json({
      error: {
        code: 'CONCURRENT_CONFLICT',
        message: 'Concurrent update detected, please retry',
      },
    });
    return;
  }

  const dbUnavailableCodes = new Set([
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EHOSTUNREACH',
    'PROTOCOL_CONNECTION_LOST',
    'ER_ACCESS_DENIED_ERROR',
    'HANDSHAKE_SSL_ERROR',
    'ER_NO_SUCH_TABLE',
    '57P01',
    '57P03',
    '28P01',
    '28000',
    '42P01',
    '08000',
    '08003',
    '08006',
  ]);
  if (dbErr?.code && dbUnavailableCodes.has(dbErr.code)) {
    logger.error('Database unavailable during request', {
      code: dbErr.code,
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(503).json({
      error: {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database connection is not ready. Please try again shortly.',
      },
    });
    return;
  }

  logger.error('Unhandled request error', {
    code: dbErr?.code,
    error: err instanceof Error ? err.message : String(err),
  });

  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    },
  });
}
