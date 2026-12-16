/**
 * Redis-backed rate-limit counters (ioredis). One INCR per key and window, with the expiry set on
 * the first hit, in a single Lua script so the counter can never be left without an expiry.
 */
import type { Logger } from '@marketing-os/core';
import { Redis } from 'ioredis';
import type { RateLimitStore } from '../auth/rate-limit.js';

const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
return { count, ttl }
`;

export interface RedisRateLimitStore extends RateLimitStore {
  close(): Promise<void>;
}

export function createRateLimitStoreFor(
  url: string,
  logger: Logger,
  timeoutMs = 1000,
): RedisRateLimitStore {
  const client = new Redis(url, {
    connectTimeout: timeoutMs,
    commandTimeout: timeoutMs,
    // Fail fast while Redis is down instead of queueing requests.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
  });
  let reportedOutage = false;
  client.on('error', (err) => {
    if (!reportedOutage) {
      reportedOutage = true;
      logger.warn({ err }, 'rate-limit redis connection error');
    }
  });
  client.on('ready', () => {
    reportedOutage = false;
  });

  /** Waits for the connection (at most timeoutMs): just after start-up it may not be ready yet. */
  function ready(): Promise<void> {
    if (client.status === 'ready') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const onReady = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        client.off('ready', onReady);
        reject(new Error('Rate-limit Redis is not connected.'));
      }, timeoutMs);
      client.once('ready', onReady);
    });
  }

  return {
    async hit(key, windowMs) {
      await ready();
      const result: unknown = await client.eval(HIT_SCRIPT, 1, key, String(windowMs));
      const [count, ttl] = Array.isArray(result) ? (result as unknown[]) : [];
      if (typeof count !== 'number' || typeof ttl !== 'number') {
        throw new Error('Unexpected rate-limit script result.');
      }
      return { count, resetMs: ttl };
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
