import { attachDatabasePool } from '@vercel/functions';
import mysql, { type Pool, type PoolConnection, type PoolOptions } from 'mysql2/promise';
import { env } from '../config/env.js';

let poolInstance: Pool | null = null;

export function buildMysqlConnectionConfig(databaseUrl: string): Pick<PoolOptions, 'uri' | 'ssl'> {
  const config: Pick<PoolOptions, 'uri' | 'ssl'> = { uri: databaseUrl };

  try {
    const url = new URL(databaseUrl);
    const sslMode = (
      url.searchParams.get('sslmode') ??
      url.searchParams.get('ssl-mode') ??
      ''
    ).toLowerCase();
    const sslAccept = (url.searchParams.get('sslaccept') ?? '').toLowerCase();
    const requiresTls =
      sslMode === 'require' ||
      sslMode === 'required' ||
      sslMode === 'verify_ca' ||
      sslMode === 'verify_identity' ||
      sslAccept === 'strict';

    if (!url.searchParams.has('ssl') && requiresTls) {
      url.searchParams.delete('sslmode');
      url.searchParams.delete('ssl-mode');
      url.searchParams.delete('sslaccept');
      config.uri = url.toString();
      config.ssl = { rejectUnauthorized: true };
    }
  } catch {
    // Pass raw URI through to mysql2 if non-standard URL syntax is supplied
  }

  return config;
}

function buildPoolOptions(databaseUrl: string): PoolOptions {
  return {
    ...buildMysqlConnectionConfig(databaseUrl),
    waitForConnections: true,
    connectionLimit: process.env.VERCEL === '1' ? 5 : 15,
    queueLimit: 0,
    timezone: 'Z',
    decimalNumbers: true,
    namedPlaceholders: false,
  };
}

export function createPool(databaseUrl = env.DATABASE_URL): Pool {
  const pool = mysql.createPool(buildPoolOptions(databaseUrl));

  if (process.env.VERCEL === '1') {
    // mysql2/promise wraps the callback Pool inside `.pool`, which @vercel/functions expects
    const rawPool = (pool as unknown as { pool?: unknown }).pool ?? pool;
    attachDatabasePool(rawPool as Parameters<typeof attachDatabasePool>[0]);
  }

  pool.on('connection', (connection) => {
    connection.query("SET time_zone = '+00:00'");
  });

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
  fn: (conn: PoolConnection) => Promise<T>,
  pool: Pool = getPool(),
): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.query("SET time_zone = '+00:00'");
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      // Ignore rollback errors after original failure
    }
    throw err;
  } finally {
    conn.release();
  }
}
