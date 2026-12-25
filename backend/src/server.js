const http = require('http');
const createApp = require('./app');
const env = require('./config/env');
const db = require('./db');
const { seedAll, DEMO_MATCH_ID } = require('./db/seed');
const { attachWebSocketServer } = require('./ws/wsServer');
const simulatorService = require('./services/simulator.service');
const logger = require('./utils/logger');

async function startServer() {
  await seedAll();

  const app = createApp();
  const server = http.createServer(app);
  const wsManager = attachWebSocketServer(server);

  server.listen(env.port, async () => {
    logger.info(`Krikbuzz Live backend listening on port ${env.port}`, {
      env: env.nodeEnv,
      dbMode: db.isUsingPglite() ? 'pglite' : 'postgresql',
      wsPath: '/ws',
    });

    // Always-live demo match simulator (generates 1 delivery every SIMULATOR_INTERVAL_MS <= 3000ms)
    try {
      await simulatorService.startSimulator(DEMO_MATCH_ID, env.simulatorIntervalMs);
    } catch (err) {
      logger.error('Failed to auto-start demo simulator', { message: err.message });
    }
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}, shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      logger.warn('Graceful shutdown timed out; exiting.');
      process.exit(1);
    }, 10000);
    if (forceTimer.unref) forceTimer.unref();

    await simulatorService.stopAllSimulators();
    wsManager.close();
    server.close(async () => {
      await db.closeDb();
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  logger.error('Failed to start server', { message: err.message, stack: err.stack });
  process.exit(1);
});
