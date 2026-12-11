const { createApp } = require('./app');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const PORT = Number(process.env.PORT) || 5000;
const configuredGcIntervalMs = Number(process.env.LIMITER_STATE_GC_INTERVAL_MS);
const LIMITER_STATE_GC_INTERVAL_MS = Number.isSafeInteger(configuredGcIntervalMs) &&
  configuredGcIntervalMs >= 1000
  ? configuredGcIntervalMs
  : 60_000;
const { app, rateLimitService } = createApp();

async function startServer() {
  try {
    await rateLimitService.initialize();
    console.log(
      `MySQL connected: ${process.env.DB_HOST || '127.0.0.1'}:${process.env.DB_PORT || 3306}/${process.env.DB_NAME}`
    );
  } catch (error) {
    console.error(`MySQL unavailable: ${error.message}`);
    console.error('The API will start in degraded mode; database-backed requests return HTTP 503.');
  }

  const server = app.listen(PORT);
  try {
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    console.log(`FlashShield Express listening on http://localhost:${PORT}`);
  } catch (error) {
    await rateLimitService.database.close();
    if (error.code === 'EADDRINUSE') {
      throw new Error(`Port ${PORT} is already in use. Stop the existing process or set PORT.`);
    }
    throw new Error(`FlashShield server failed to start: ${error.message}`);
  }

  let cleanupInProgress = null;
  const cleanupExpiredStates = async () => {
    if (cleanupInProgress) {
      return cleanupInProgress;
    }
    cleanupInProgress = rateLimitService.database.expireLimiterStates()
      .then((deletedCount) => {
        if (deletedCount > 0) {
          console.log(`Expired ${deletedCount} inactive limiter state row(s).`);
        }
      })
      .catch((error) => {
        console.error(`Limiter state cleanup failed: ${error.message}`);
      })
      .finally(() => {
        cleanupInProgress = null;
      });
    return cleanupInProgress;
  };
  void cleanupExpiredStates();
  const cleanupTimer = setInterval(cleanupExpiredStates, LIMITER_STATE_GC_INTERVAL_MS);
  cleanupTimer.unref();

  async function shutdown(signal) {
    console.log(`${signal} received; shutting down FlashShield.`);
    clearInterval(cleanupTimer);
    server.close(async () => {
      try {
        await cleanupInProgress;
        await rateLimitService.database.close();
      } catch (error) {
        console.error(`Database shutdown error: ${error.message}`);
      }
      process.exitCode = 0;
    });
  }

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  return server;
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(`FlashShield startup failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { startServer };
