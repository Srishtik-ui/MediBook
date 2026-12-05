import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { closePool, getPool } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { hashPassword } from '../modules/auth/auth.service.js';

function readArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return undefined;
}

const adminSchema = z.object({
  email: z.string().email(),
  password: z.string().min(10, 'Admin password must be at least 10 characters'),
  fullName: z.string().min(2).max(150),
});

async function main() {
  const input = adminSchema.parse({
    email: readArg('--email') ?? process.env.ADMIN_EMAIL,
    password: readArg('--password') ?? process.env.ADMIN_PASSWORD,
    fullName: readArg('--name') ?? process.env.ADMIN_NAME ?? 'Clinic Administrator',
  });

  const email = input.email.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);
  const pool = getPool();

  const [existing] = await pool.query<RowDataPacket[]>(
    'SELECT id, role FROM users WHERE email = ? LIMIT 1',
    [email],
  );

  if (existing.length > 0) {
    logger.warn('User with supplied email already exists; skipping admin creation');
    return;
  }

  const [res] = await pool.query<ResultSetHeader>(
    `INSERT INTO users (email, password_hash, role, full_name, is_active)
     VALUES (?, ?, 'ADMIN', ?, 1)`,
    [email, passwordHash, input.fullName.trim()],
  );

  logger.info('Created clinic administrator account', { userId: Number(res.insertId) });
}

main()
  .then(async () => {
    await closePool();
    process.exit(0);
  })
  .catch(async (err) => {
    logger.error('Failed to create admin account', {
      error: err instanceof Error ? err.message : String(err),
    });
    await closePool();
    process.exit(1);
  });
