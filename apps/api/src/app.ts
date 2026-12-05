import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { RowDataPacket } from 'mysql2/promise';
import { REQUIRED_SCHEMA_VERSION } from './db/migrate.js';
import { getPool } from './db/pool.js';
import { AppError } from './lib/errors.js';
import { errorHandler } from './middleware/errorHandler.js';
import { getAllowedOrigins } from './middleware/originCheck.js';
import { apiGlobalRateLimiter } from './middleware/rateLimit.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { appointmentsRouter } from './modules/appointments/appointments.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { availabilityRouter } from './modules/availability/availability.routes.js';
import { doctorsRouter } from './modules/doctors/doctors.routes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
        },
      },
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );
  app.use(
    cors({
      origin(requestOrigin, callback) {
        if (!requestOrigin || getAllowedOrigins().has(requestOrigin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );
  // Prevent stream-already-read errors if a serverless wrapper pre-parsed JSON body
  app.use((req, _res, next) => {
    const typedReq = req as express.Request & { _body?: boolean };
    if (req.body !== undefined && !req.readable && !typedReq._body) {
      try {
        if (Buffer.byteLength(JSON.stringify(req.body), 'utf8') > 64 * 1024) {
          return next(new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 64kb limit'));
        }
      } catch {
        return next(new AppError(400, 'INVALID_JSON', 'Malformed JSON request body'));
      }
      typedReq._body = true;
    }
    return next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use('/api/v1', apiGlobalRateLimiter);

  // Lightweight liveness probe
  app.get('/api/v1/health/live', (_req, res) => {
    res.json({ status: 'ok', service: 'medibook-api' });
  });

  // Readiness probe: verifies MySQL connection and required schema migration version
  app.get('/api/v1/health/ready', async (_req, res) => {
    try {
      const pool = getPool();
      await pool.query('SELECT 1');
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT version FROM schema_migrations WHERE version = ? LIMIT 1',
        [REQUIRED_SCHEMA_VERSION],
      );
      if (rows.length === 0) {
        res.status(503).json({
          status: 'not_ready',
          reason: 'Required database migration has not been applied',
          requiredSchemaVersion: REQUIRED_SCHEMA_VERSION,
        });
        return;
      }
      res.json({
        status: 'ready',
        schemaVersion: REQUIRED_SCHEMA_VERSION,
      });
    } catch {
      res.status(503).json({
        status: 'not_ready',
        reason: 'Database unavailable',
      });
    }
  });

  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/doctors', doctorsRouter);
  app.use('/api/v1/availability', availabilityRouter);
  app.use('/api/v1/appointments', appointmentsRouter);
  app.use('/api/v1/admin', adminRouter);

  app.use((_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Endpoint not found',
      },
    });
  });

  app.use(errorHandler);

  return app;
}
