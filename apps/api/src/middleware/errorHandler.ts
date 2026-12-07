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

  const mysqlErr = err as { code?: string; errno?: number; message?: string };
  if (mysqlErr?.code === 'ER_DUP_ENTRY') {
    res.status(409).json({
      error: {
        code: 'CONFLICT',
        message: 'Resource already exists or conflicts with an existing record',
      },
    });
    return;
  }

  if (mysqlErr?.code === 'ER_LOCK_DEADLOCK' || mysqlErr?.code === 'ER_LOCK_WAIT_TIMEOUT') {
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
  ]);
  if (mysqlErr?.code && dbUnavailableCodes.has(mysqlErr.code)) {
    logger.error('Database unavailable during request', {
      code: mysqlErr.code,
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
    code: mysqlErr?.code,
    error: err instanceof Error ? err.message : String(err),
  });

  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    },
  });
}
