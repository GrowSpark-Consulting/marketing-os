/** Redis-backed rate-limit counters against the real Redis (fails, does not skip, without it). */
import { randomUUID } from 'node:crypto';
import { createLogger } from '@marketing-os/core';
import { afterAll, describe, expect, it } from 'vitest';
import { requireEnv } from '../test/accounts-harness.js';
import { createRateLimitStoreFor } from './rate-limit-store.js';

const store = createRateLimitStoreFor(requireEnv('REDIS_URL'), createLogger({ level: 'silent' }));
afterAll(() => store.close());

describe('Redis rate-limit store', () => {
  it('counts hits per key in a window with an expiry', async () => {
    const key = `rl:test:${randomUUID()}`;
    const first = await store.hit(key, 2000);
    expect(first.count).toBe(1);
    expect(first.resetMs).toBeGreaterThan(1000);
    expect(first.resetMs).toBeLessThanOrEqual(2000);
    expect((await store.hit(key, 2000)).count).toBe(2);
    expect((await store.hit(`${key}:other`, 2000)).count).toBe(1);
  });

  it('starts a new window after the expiry', async () => {
    const key = `rl:test:${randomUUID()}`;
    await store.hit(key, 50);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect((await store.hit(key, 50)).count).toBe(1);
  });

  it('rejects quickly when Redis is unreachable', async () => {
    const down = createRateLimitStoreFor(
      'redis://127.0.0.1:1',
      createLogger({ level: 'silent' }),
      200,
    );
    await expect(down.hit('rl:x', 1000)).rejects.toThrow();
    await down.close();
  });
});
