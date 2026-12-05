import { createApp } from './app.js';
import { env } from './config/env.js';
import { closePool } from './db/pool.js';
import { logger } from './lib/logger.js';
import { refreshAllDoctorsSlots } from './modules/availability/slotGenerator.service.js';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info('MediBook API listening', {
    port: env.PORT,
    env: env.NODE_ENV,
    timezone: env.CLINIC_TIMEZONE,
  });
});

// Periodically refresh the rolling 30-day slot window
const slotTimer = setInterval(() => {
  refreshAllDoctorsSlots()
    .then((count) => {
      logger.info('Refreshed rolling slot window', { doctorsProcessed: count });
    })
    .catch((err) => {
      logger.error('Failed to refresh rolling slot window', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
}, env.SLOT_REFRESH_INTERVAL_MS);
slotTimer.unref();

async function shutdown(signal: string) {
  logger.info('Shutting down API server', { signal });
  clearInterval(slotTimer);
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
