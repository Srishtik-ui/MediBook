import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { buildPgPoolConfig, getPool } from './pool.js';
import { ensureDefaultSpecialties } from './specialties.js';

export const REQUIRED_SCHEMA_VERSION = '003_payment_fields.sql';
const SCHEMA_ADVISORY_LOCK_ID = 8421001;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../../../db/migrations');

let schemaReadyPromise: Promise<void> | null = null;

export async function runMigrations(databaseUrl = env.DATABASE_URL): Promise<string[]> {
  const poolCfg = buildPgPoolConfig(databaseUrl);
  const client = new Client({
    connectionString: poolCfg.connectionString,
    ssl: poolCfg.ssl,
  });

  await client.connect();
  try {
    await client.query("SET TIME ZONE 'UTC'");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(100) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const { rows } = await client.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC',
    );
    const applied = new Set(rows.map((r) => String(r.version)));

    const files = (await fs.readdir(migrationsDir))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const newlyApplied: string[] = [];
    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
      newlyApplied.push(file);
      logger.info('Applied database migration', { version: file });
    }

    if (newlyApplied.length === 0) {
      logger.info('Database schema is already up to date');
    }

    return newlyApplied;
  } finally {
    await client.end();
  }
}

/**
 * Ensures migrations and default clinic specialties exist on cold start (used on Vercel serverless).
 * Resets cached promise on failure so subsequent requests retry if the DB comes back online.
 */
export async function ensureSchemaInitialized(): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      const pool = getPool();
      let hasRequiredSchema = false;

      try {
        const { rows } = await pool.query<{ version: string }>(
          'SELECT version FROM schema_migrations WHERE version = $1 LIMIT 1',
          [REQUIRED_SCHEMA_VERSION],
        );
        hasRequiredSchema = rows.length > 0;
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code !== '42P01') {
          throw err;
        }
      }

      if (!hasRequiredSchema) {
        const lockClient = await pool.connect();
        try {
          await lockClient.query('SELECT pg_advisory_lock($1)', [SCHEMA_ADVISORY_LOCK_ID]);
          await runMigrations();
        } finally {
          try {
            await lockClient.query('SELECT pg_advisory_unlock($1)', [SCHEMA_ADVISORY_LOCK_ID]);
          } catch {
            // Ignore unlock errors
          }
          lockClient.release();
        }
      }

      const { rows: specCountRows } = await pool.query<{ cnt: string }>(
        'SELECT COUNT(*) AS cnt FROM specialties',
      );
      if (Number(specCountRows[0]?.cnt ?? 0) === 0) {
        await ensureDefaultSpecialties(pool);
      }
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }

  return schemaReadyPromise;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  runMigrations()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      logger.error('Migration failed', { error: err instanceof Error ? err.message : String(err) });
      process.exit(1);
    });
}
