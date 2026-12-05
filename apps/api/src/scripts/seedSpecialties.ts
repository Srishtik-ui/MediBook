import { closePool, getPool } from '../db/pool.js';
import { logger } from '../lib/logger.js';

const DEFAULT_SPECIALTIES = [
  { name: 'General Medicine', slug: 'general-medicine' },
  { name: 'Cardiology', slug: 'cardiology' },
  { name: 'Dermatology', slug: 'dermatology' },
  { name: 'Pediatrics', slug: 'pediatrics' },
  { name: 'Orthopedics', slug: 'orthopedics' },
];

async function main() {
  const pool = getPool();
  for (const spec of DEFAULT_SPECIALTIES) {
    await pool.query(
      'INSERT INTO specialties (name, slug) VALUES (?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)',
      [spec.name, spec.slug],
    );
  }
  logger.info('Clinic specialties initialized', { count: DEFAULT_SPECIALTIES.length });
}

main()
  .then(async () => {
    await closePool();
    process.exit(0);
  })
  .catch(async (err) => {
    logger.error('Failed to initialize clinic specialties', {
      error: err instanceof Error ? err.message : String(err),
    });
    await closePool();
    process.exit(1);
  });
