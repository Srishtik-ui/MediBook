import { attachDatabasePool } from '@vercel/functions';
import mysql, { type Pool, type PoolConnection, type PoolOptions } from 'mysql2/promise';
import { env } from '../config/env.js';

let poolInstance: Pool | null = null;

function buildPoolOptions(databaseUrl: string): PoolOptions {
  const options: PoolOptions = {
    uri: databaseUrl,
    waitForConnections: true,
    connectionLimit: process.env.VERCEL === '1' ? 5 : 15,
    queueLimit: 0,
    timezone: 'Z',
    decimalNumbers: true,
    namedPlaceholders: false,
  };

  try {
    const url = new URL(databaseUrl);
    const sslMode = (url.searchParams.get('sslmode') ?? url.searchParams.get('ssl-mode') ?? '').toLowerCase();
    if (!url.searchParams.has('ssl') && (sslMode === 'require' || sslMode === 'required' || sslMode === 'verify_ca' || sslMode === 'verify_identity')) {
      url.searchParams.delete('sslmode');
      url.searchParams.delete('ssl-mode');
      options.uri = url.toString();
      options.ssl = { rejectUnauthorized: true };
    }
  } catch {
    // Pass raw URI through to mysql2 if non-standard URL syntax is supplied
  }

  return options;
}

export function createPool(databaseUrl = env.DATABASE_URL): Pool {
  const pool = mysql.createPool(buildPoolOptions(databaseUrl));

  if (process.env.VERCEL === '1') {
    attachDatabasePool(pool);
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
