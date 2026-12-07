import { closePool, getPool } from '../db/pool.js';
import { DEFAULT_SPECIALTIES, ensureDefaultSpecialties } from '../db/specialties.js';
import { logger } from '../lib/logger.js';

async function main() {
  const pool = getPool();
  await ensureDefaultSpecialties(pool);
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
