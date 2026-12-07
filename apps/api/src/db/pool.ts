import { attachDatabasePool } from '@vercel/functions';
import { Pool, type PoolClient, type PoolConfig, type QueryResultRow } from 'pg';
import { env } from '../config/env.js';

export type DbRow = QueryResultRow;

export interface DbQueryClient {
  query<T extends QueryResultRow = DbRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
}

let poolInstance: Pool | null = null;

export function buildPgPoolConfig(databaseUrl: string): PoolConfig {
  const config: PoolConfig = {
    connectionString: databaseUrl,
    max: process.env.VERCEL === '1' ? 5 : 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };

  try {
    const url = new URL(databaseUrl);
    const sslMode = (url.searchParams.get('sslmode') ?? '').toLowerCase();
    const isRemoteHost = url.hostname !== 'localhost' && url.hostname !== '127.0.0.1';
    if (
      sslMode === 'require' ||
      sslMode === 'verify-ca' ||
      sslMode === 'verify-full' ||
      (isRemoteHost && sslMode !== 'disable')
    ) {
      config.ssl = { rejectUnauthorized: true };
    }
  } catch {
    // Allow pg to parse non-standard connection strings directly
  }

  return config;
}

export function createPool(databaseUrl = env.DATABASE_URL): Pool {
  const pool = new Pool(buildPgPoolConfig(databaseUrl));

  if (process.env.VERCEL === '1') {
    attachDatabasePool(pool);
  }

  return pool;
}

export function getPool(): Pool {
  if (!poolInstance) {
    poolInstance = createPool();
  }
  return poolInstance;
}

export async function closePool(): Promise<void> {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
  }
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  pool: Pool = getPool(),
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("SET TIME ZONE 'UTC'");
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors after original failure
    }
    throw err;
  } finally {
    client.release();
  }
}
