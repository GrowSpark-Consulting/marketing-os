/**
 * API entry point: validate config, connect probes, listen, shut down gracefully.
 * Run with `pnpm dev` (repo root) or `pnpm --filter @marketing-os/api start` after a build.
 */
import { ConfigError, createLogger, loadConfig, type Config } from '@marketing-os/core';
import { createDatabaseProbe } from '@marketing-os/db';
import { createApp } from './app.js';
import { createRedisProbe } from './infra/redis.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

function readConfig(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      // The logger needs config, so report config problems on stderr and refuse to start.
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const config = readConfig();
const logger = createLogger({
  level: config.logLevel,
  base: { service: 'api', env: config.appEnv },
});

const database = createDatabaseProbe(config.databaseUrl);
const redis = createRedisProbe(config.redisUrl, logger);

const app = createApp({
  config,
  logger,
  readiness: { database: () => database.check(), redis: () => redis.check() },
});

const server = app.listen(config.apiPort, (error) => {
  if (error) {
    logger.fatal({ err: error }, 'API failed to start');
    process.exit(1);
  }
  logger.info({ port: config.apiPort }, `API listening on http://localhost:${config.apiPort}`);
});

let shuttingDown = false;

async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ reason }, 'shutting down');

  const forceExit = setTimeout(() => {
    logger.error('graceful shutdown timed out; closing open connections');
    server.closeAllConnections();
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  // Stop accepting connections and wait for in-flight requests to finish.
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeIdleConnections();
  });
  await Promise.allSettled([database.close(), redis.close()]);
  logger.info('shutdown complete');
  process.exit(exitCode);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(signal, 0));
}
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'uncaught exception');
  process.exit(1);
});
