import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { buildMysqlConnectionConfig, getPool } from './pool.js';
import { ensureDefaultSpecialties } from './specialties.js';

export const REQUIRED_SCHEMA_VERSION = '001_initial_schema.sql';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../../../db/migrations');

let schemaReadyPromise: Promise<void> | null = null;

export async function runMigrations(databaseUrl = env.DATABASE_URL): Promise<string[]> {
  const conn = await mysql.createConnection({
    ...buildMysqlConnectionConfig(databaseUrl),
    multipleStatements: true,
    timezone: 'Z',
  });

  try {
    await conn.query("SET time_zone = '+00:00'");
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(100) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const [rows] = await conn.query<mysql.RowDataPacket[]>(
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
      await conn.query(sql);
      await conn.query('INSERT INTO schema_migrations (version) VALUES (?)', [file]);
      newlyApplied.push(file);
      logger.info('Applied database migration', { version: file });
    }

    if (newlyApplied.length === 0) {
      logger.info('Database schema is already up to date');
    }

    return newlyApplied;
  } finally {
    await conn.end();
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
        const [rows] = await pool.query<mysql.RowDataPacket[]>(
          'SELECT version FROM schema_migrations WHERE version = ? LIMIT 1',
          [REQUIRED_SCHEMA_VERSION],
        );
        hasRequiredSchema = rows.length > 0;
      } catch (err) {
        const mysqlErr = err as { code?: string };
        if (mysqlErr?.code !== 'ER_NO_SUCH_TABLE') {
          throw err;
        }
      }

      if (!hasRequiredSchema) {
        const lockConn = await pool.getConnection();
        try {
          await lockConn.query("SELECT GET_LOCK('medibook_schema_init', 15)");
          await runMigrations();
        } finally {
          try {
            await lockConn.query("SELECT RELEASE_LOCK('medibook_schema_init')");
          } catch {
            // Ignore unlock errors
          }
          lockConn.release();
        }
      }

      const [specCountRows] = await pool.query<mysql.RowDataPacket[]>(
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
