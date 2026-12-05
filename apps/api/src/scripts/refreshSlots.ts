import { closePool } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { refreshAllDoctorsSlots } from '../modules/availability/slotGenerator.service.js';

refreshAllDoctorsSlots()
  .then(async (count) => {
    logger.info('Manual slot refresh completed', { doctorsProcessed: count });
    await closePool();
    process.exit(0);
  })
  .catch(async (err) => {
    logger.error('Manual slot refresh failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    await closePool();
    process.exit(1);
  });
