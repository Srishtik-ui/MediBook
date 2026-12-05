import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { waitUntil } from '@vercel/functions';
import type { RowDataPacket } from 'mysql2/promise';
import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { closePool, getPool, withTransaction } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { renderEmailTemplate } from './emailTemplates.js';

export interface EmailJobRow extends RowDataPacket {
  id: number;
  template: string;
  recipient_email: string;
  subject: string;
  payload_json: unknown;
  attempts: number;
  max_attempts: number;
}

export interface EmailSender {
  sendMail: (msg: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }) => Promise<unknown>;
}

export function createSmtpTransport(): EmailSender {
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    disableFileAccess: true,
    disableUrlAccess: true,
    ...(env.SMTP_USER
      ? {
          auth: {
            user: env.SMTP_USER,
            pass: env.SMTP_PASS,
          },
        }
      : {}),
  });
}

export async function claimNextEmailJob(
  leaseOwner: string,
  leaseSeconds = env.EMAIL_WORKER_LEASE_SECONDS,
): Promise<EmailJobRow | null> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<EmailJobRow[]>(
      `SELECT id, template, recipient_email, subject, payload_json, attempts, max_attempts
       FROM email_outbox
       WHERE (status = 'PENDING' AND next_attempt_at_utc <= NOW(3))
          OR (status = 'PROCESSING' AND lease_expires_at_utc <= NOW(3))
       ORDER BY next_attempt_at_utc ASC, id ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
    );

    const job = rows[0];
    if (!job) {
      return null;
    }

    await conn.query(
      `UPDATE email_outbox
       SET status = 'PROCESSING',
           lease_owner = ?,
           lease_expires_at_utc = DATE_ADD(NOW(3), INTERVAL ? SECOND),
           attempts = attempts + 1
       WHERE id = ?`,
      [leaseOwner, leaseSeconds, job.id],
    );

    return {
      ...job,
      id: Number(job.id),
      attempts: Number(job.attempts) + 1,
      max_attempts: Number(job.max_attempts),
    };
  });
}

export async function processSingleEmailJob(
  sender: EmailSender,
  leaseOwner: string,
  leaseSeconds = env.EMAIL_WORKER_LEASE_SECONDS,
): Promise<'SENT' | 'RETRIED' | 'FAILED' | 'EMPTY'> {
  const job = await claimNextEmailJob(leaseOwner, leaseSeconds);
  if (!job) {
    return 'EMPTY';
  }

  const pool = getPool();
  const payload =
    typeof job.payload_json === 'string'
      ? (JSON.parse(job.payload_json) as Record<string, unknown>)
      : ((job.payload_json ?? {}) as Record<string, unknown>);

  try {
    const rendered = renderEmailTemplate(job.template, payload);
    await sender.sendMail({
      from: env.SMTP_FROM,
      to: job.recipient_email,
      subject: job.subject,
      text: rendered.text,
      html: rendered.html,
    });

    await pool.query(
      `UPDATE email_outbox
       SET status = 'SENT',
           sent_at_utc = NOW(3),
           lease_owner = NULL,
           lease_expires_at_utc = NULL,
           last_error = NULL
       WHERE id = ? AND lease_owner = ?`,
      [job.id, leaseOwner],
    );

    logger.info('Email job sent', { jobId: job.id, template: job.template, attempt: job.attempts });
    return 'SENT';
  } catch (err) {
    const errMessage = err instanceof Error ? err.message : String(err);

    if (job.attempts >= job.max_attempts) {
      await pool.query(
        `UPDATE email_outbox
         SET status = 'FAILED',
             lease_owner = NULL,
             lease_expires_at_utc = NULL,
             last_error = ?
         WHERE id = ? AND lease_owner = ?`,
        [errMessage.slice(0, 2000), job.id, leaseOwner],
      );
      logger.error('Email job permanently failed', {
        jobId: job.id,
        template: job.template,
        attempts: job.attempts,
        error: errMessage,
      });
      return 'FAILED';
    }

    const backoffSeconds = Math.min(300, Math.pow(2, job.attempts) * 5);
    await pool.query(
      `UPDATE email_outbox
       SET status = 'PENDING',
           next_attempt_at_utc = DATE_ADD(NOW(3), INTERVAL ? SECOND),
           lease_owner = NULL,
           lease_expires_at_utc = NULL,
           last_error = ?
       WHERE id = ? AND lease_owner = ?`,
      [backoffSeconds, errMessage.slice(0, 2000), job.id, leaseOwner],
    );

    logger.warn('Email job failed, scheduled for retry', {
      jobId: job.id,
      template: job.template,
      attempts: job.attempts,
      backoffSeconds,
      error: errMessage,
    });
    return 'RETRIED';
  }
}

export async function drainEmailOutboxOnce(options?: {
  maxJobs?: number;
  leaseOwner?: string;
  sender?: EmailSender;
}): Promise<{ sent: number; retried: number; failed: number }> {
  const maxJobs = options?.maxJobs ?? 10;
  const leaseOwner =
    options?.leaseOwner ?? `serverless-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const sender = options?.sender ?? createSmtpTransport();

  const summary = { sent: 0, retried: 0, failed: 0 };
  for (let i = 0; i < maxJobs; i += 1) {
    const outcome = await processSingleEmailJob(sender, leaseOwner);
    if (outcome === 'EMPTY') break;
    if (outcome === 'SENT') summary.sent += 1;
    else if (outcome === 'RETRIED') summary.retried += 1;
    else if (outcome === 'FAILED') summary.failed += 1;
  }
  return summary;
}

export function triggerServerlessEmailDrain(): void {
  if (process.env.VERCEL !== '1') {
    return;
  }
  waitUntil(
    drainEmailOutboxOnce({ maxJobs: 10 }).catch((err) => {
      logger.error('Serverless email drain failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }),
  );
}

async function runWorkerLoop(): Promise<void> {
  const leaseOwner = `worker-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const sender = createSmtpTransport();
  let stopping = false;

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    logger.info('Stopping email worker', { leaseOwner });
    await closePool();
    process.exit(0);
  };

  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  logger.info('Email worker started', { leaseOwner, pollMs: env.EMAIL_WORKER_POLL_MS });

  while (!stopping) {
    try {
      const result = await processSingleEmailJob(sender, leaseOwner);
      if (result === 'EMPTY') {
        await new Promise((resolve) => setTimeout(resolve, env.EMAIL_WORKER_POLL_MS));
      }
    } catch (err) {
      logger.error('Email worker loop error', {
        error: err instanceof Error ? err.message : String(err),
      });
      await new Promise((resolve) => setTimeout(resolve, env.EMAIL_WORKER_POLL_MS));
    }
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  runWorkerLoop().catch((err) => {
    logger.error('Email worker crashed', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
