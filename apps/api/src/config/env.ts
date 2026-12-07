import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../../.env');
dotenv.config({ path: rootEnvPath });
dotenv.config();

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_ORIGIN: z.string().url().default('http://localhost:5173'),
  API_BASE_URL: z.string().url().default('http://localhost:4000'),
  CRON_SECRET: z.string().optional().default(''),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_SECRET: z.string().min(32, 'REFRESH_TOKEN_SECRET must be at least 32 characters'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(14),
  COOKIE_SECURE: booleanString,
  SMTP_HOST: z.string().min(1).default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_SECURE: booleanString,
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_FROM: z.string().min(1).default('MediBook Clinic <no-reply@medibook.local>'),
  EMAIL_WORKER_POLL_MS: z.coerce.number().int().positive().default(2000),
  EMAIL_WORKER_LEASE_SECONDS: z.coerce.number().int().positive().default(60),
  EMAIL_WORKER_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  SLOT_HORIZON_DAYS: z.coerce.number().int().positive().default(30),
  SLOT_REFRESH_INTERVAL_MS: z.coerce.number().int().positive().default(3600000),
  CLINIC_NAME: z.string().min(1).default('MediBook Clinic'),
  CLINIC_TIMEZONE: z.literal('Asia/Kolkata').default('Asia/Kolkata'),
});

export type AppEnv = z.infer<typeof envSchema>;

const PLACEHOLDER_SECRETS = new Set([
  'replace-with-32-plus-char-dev-access-secret-key',
  'replace-with-32-plus-char-dev-refresh-secret-key',
]);

export function loadEnv(): AppEnv {
  const runtimeEnv: NodeJS.ProcessEnv = { ...process.env };

  // Prefer Vercel Marketplace Postgres variables (e.g. Neon) over stale or legacy URLs
  const preferredPostgresUrl =
    runtimeEnv.POSTGRES_URL ||
    runtimeEnv.DATABASE_URL_POOLED ||
    runtimeEnv.POSTGRES_PRISMA_URL ||
    runtimeEnv.POSTGRES_URL_NON_POOLING ||
    runtimeEnv.DATABASE_URL_UNPOOLED;

  const currentDbUrl = runtimeEnv.DATABASE_URL ?? '';
  const isLocalOrMySql =
    !currentDbUrl ||
    /^mysql:/i.test(currentDbUrl) ||
    /\/\/[^/]*@(localhost|127\.0\.0\.1)(:|\/|$)/i.test(currentDbUrl);

  if (preferredPostgresUrl && (isLocalOrMySql || runtimeEnv.VERCEL === '1')) {
    runtimeEnv.DATABASE_URL = preferredPostgresUrl;
  }

  if (runtimeEnv.VERCEL === '1') {
    const inferredHost =
      runtimeEnv.VERCEL_ENV === 'production'
        ? runtimeEnv.VERCEL_PROJECT_PRODUCTION_URL || runtimeEnv.VERCEL_URL
        : runtimeEnv.VERCEL_URL || runtimeEnv.VERCEL_PROJECT_PRODUCTION_URL;

    if (inferredHost) {
      const vercelOrigin = `https://${inferredHost.replace(/^https?:\/\//, '')}`;
      if (!runtimeEnv.APP_ORIGIN || /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(runtimeEnv.APP_ORIGIN)) {
        runtimeEnv.APP_ORIGIN = vercelOrigin;
      }
      if (!runtimeEnv.API_BASE_URL || /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(runtimeEnv.API_BASE_URL)) {
        runtimeEnv.API_BASE_URL = vercelOrigin;
      }
    }
    if (!runtimeEnv.COOKIE_SECURE || runtimeEnv.COOKIE_SECURE === 'false' || runtimeEnv.COOKIE_SECURE === '0') {
      runtimeEnv.COOKIE_SECURE = 'true';
    }
  }

  const parsed = envSchema.safeParse(runtimeEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const data = parsed.data;
  if (data.JWT_ACCESS_SECRET === data.REFRESH_TOKEN_SECRET) {
    throw new Error('Invalid environment configuration: JWT_ACCESS_SECRET and REFRESH_TOKEN_SECRET must differ');
  }
  if (data.NODE_ENV === 'production') {
    if (
      PLACEHOLDER_SECRETS.has(data.JWT_ACCESS_SECRET) ||
      PLACEHOLDER_SECRETS.has(data.REFRESH_TOKEN_SECRET)
    ) {
      throw new Error('Invalid environment configuration: placeholder auth secrets cannot be used in production');
    }
  }
  return data;
}

export const env = loadEnv();
