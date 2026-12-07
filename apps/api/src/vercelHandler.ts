import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { ensureSchemaInitialized } from './db/migrate.js';
import { logger } from './lib/logger.js';
import { refreshAllDoctorsSlots } from './modules/availability/slotGenerator.service.js';
import { drainEmailOutboxOnce } from './workers/emailWorker.js';

let cachedApp: ReturnType<typeof createApp> | null = null;

function getApp() {
  if (!cachedApp) {
    cachedApp = createApp();
  }
  return cachedApp;
}

/**
 * Restores the original `/api/v1/*` request path after a Vercel rewrite to `/api/index?__vpath=...`.
 */
export async function vercelApiHandler(req: IncomingMessage, res: ServerResponse) {
  const rawUrl = req.url || '/';
  const parsed = new URL(rawUrl, 'http://localhost');

  if (parsed.pathname === '/api/index' || parsed.pathname === '/api/index/') {
    const vpath = parsed.searchParams.get('__vpath') ?? '';
    parsed.searchParams.delete('__vpath');
    const cleanPath = vpath.replace(/^\/+/, '');
    const qs = parsed.searchParams.toString();
    req.url = `/api/v1${cleanPath ? `/${cleanPath}` : ''}${qs ? `?${qs}` : ''}`;
  }

  const normalizedPath = (req.url || '/').split('?')[0];
  if (normalizedPath !== '/api/v1/health/live') {
    try {
      await ensureSchemaInitialized();
    } catch (err) {
      const mysqlErr = err as { code?: string; message?: string };
      logger.error('Database initialization failed during request', {
        code: mysqlErr?.code,
        error: err instanceof Error ? err.message : String(err),
      });
      if (normalizedPath !== '/api/v1/health/ready') {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            error: {
              code: 'DATABASE_UNAVAILABLE',
              message: 'Database connection is not ready. Please try again shortly.',
            },
          }),
        );
        return;
      }
    }
  }

  return getApp()(req as Parameters<ReturnType<typeof createApp>>[0], res as Parameters<ReturnType<typeof createApp>>[1]);
}

function verifyBearerSecret(authHeader: string | undefined, expectedSecret: string): boolean {
  if (!expectedSecret || expectedSecret.length < 16 || !authHeader?.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const actualDigest = crypto.createHash('sha256').update(token).digest();
  const expectedDigest = crypto.createHash('sha256').update(expectedSecret).digest();
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

/**
 * Authenticated maintenance handler for Vercel Cron Jobs (drains email retries and refreshes doctor slots).
 */
export async function vercelCronHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } }));
    return;
  }

  const authHeader =
    typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
  const expectedSecret = process.env.CRON_SECRET ?? env.CRON_SECRET;

  if (!verifyBearerSecret(authHeader, expectedSecret)) {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Invalid cron secret' } }));
    return;
  }

  await ensureSchemaInitialized();
  const emailSummary = await drainEmailOutboxOnce({ maxJobs: 25 });
  const doctorsProcessed = await refreshAllDoctorsSlots();

  logger.info('Vercel cron maintenance completed', {
    sent: emailSummary.sent,
    retried: emailSummary.retried,
    failed: emailSummary.failed,
    doctorsProcessed,
  });

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: true, emailSummary, doctorsProcessed }));
}
