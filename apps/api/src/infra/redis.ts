/**
 * Redis readiness probe (ioredis). Day 5 moves Redis connections into packages/queue for BullMQ;
 * this probe then reuses that connection.
 */
import type { Logger } from '@marketing-os/core';
import { Redis } from 'ioredis';

export interface RedisProbe {
  /** Resolves when PING succeeds; rejects at once while disconnected (no offline queue). */
  check(): Promise<void>;
  close(): Promise<void>;
}

export function createRedisProbe(url: string, logger: Logger, timeoutMs = 2000): RedisProbe {
  const client = new Redis(url, {
    connectTimeout: timeoutMs,
    commandTimeout: timeoutMs,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
  });

  // ioredis emits an error on every failed reconnect; log once per outage, not every retry.
  let reportedOutage = false;
  client.on('error', (err) => {
    if (!reportedOutage) {
      reportedOutage = true;
      logger.warn({ err }, 'redis connection error');
    }
  });
  client.on('ready', () => {
    if (reportedOutage) logger.info('redis connection restored');
    reportedOutage = false;
  });

  return {
    async check() {
      await client.ping();
    },
    async close() {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    },
  };
}
