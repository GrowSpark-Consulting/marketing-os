/**
 * The Redis limiter against the real Redis (Week 3 plan day 15): two limiters with their own
 * connections stand for two processes (the API and a worker). Locks and gates set by one are seen by
 * the other, a lock left by a crashed call expires, and gate keys expire on their own. Every run uses
 * its own key prefix, so it never touches the dev limiter's keys.
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createMetaClient,
  createRedisMetaLimiter,
  MetaApiError,
  type MetaRateLimiter,
} from './index.js';
import { blockRealFetch, fixture, fixtureFetch, TEST_CONFIG, TEST_TOKEN } from './test-support.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set. Start Docker (pnpm infra:up) and create .env.`);
  }
  return value;
}

const redisUrl = requireEnv('REDIS_URL');
const prefix = `meta-limit-test-${randomUUID().slice(0, 8)}`;
let redisA: Redis;
let redisB: Redis;
let api: MetaRateLimiter;
let worker: MetaRateLimiter;

function limiterOn(redis: Redis): MetaRateLimiter {
  return createRedisMetaLimiter({
    redis: { eval: (script, numKeys, ...args) => redis.eval(script, numKeys, ...args) },
    prefix,
    onError: (error) => {
      throw error;
    },
  });
}

beforeAll(() => {
  blockRealFetch();
  // Fail fast (not hang) if Redis stops answering.
  const options = { maxRetriesPerRequest: 1, connectTimeout: 5000, commandTimeout: 5000 };
  redisA = new Redis(redisUrl, options);
  redisB = new Redis(redisUrl, options);
  api = limiterOn(redisA);
  worker = limiterOn(redisB);
});

afterAll(async () => {
  const keys = await redisA.keys(`${prefix}:*`);
  if (keys.length > 0) await redisA.del(...keys);
  await redisA.quit();
  await redisB.quit();
});

const lock = { exclusive: true, lockMs: 10_000 } as const;

describe('Redis limiter shared by two processes', () => {
  it('one call per ad account across processes; other ad accounts are free', async () => {
    const now = Date.now();
    const taken = await api.tryAcquire('b1:act_1', { ...lock, now });
    expect(taken.ok).toBe(true);
    const busy = await worker.tryAcquire('b1:act_1', { ...lock, now });
    expect(busy).toMatchObject({ ok: false, reason: 'busy' });
    if (busy.ok) throw new Error('unreachable');
    expect(busy.waitMs).toBeGreaterThan(0);
    expect(busy.waitMs).toBeLessThanOrEqual(10_000);
    expect((await worker.tryAcquire('b1:act_2', { ...lock, now })).ok).toBe(true);

    // Only the holder frees it.
    await worker.release('b1:act_1', 'not-the-token', { blockedUntil: 0, nextAt: -1 }, now);
    expect((await worker.tryAcquire('b1:act_1', { ...lock, now })).ok).toBe(false);
    await api.release(
      'b1:act_1',
      taken.ok ? taken.token : null,
      { blockedUntil: 0, nextAt: -1 },
      now,
    );
    expect((await worker.tryAcquire('b1:act_1', { ...lock, now })).ok).toBe(true);
  });

  it('a gate closed by one process holds the other back, only ever moves later, and expires', async () => {
    const now = Date.now();
    await api.release('b1:act_3', null, { blockedUntil: now + 5_000, nextAt: -1 }, now);
    await api.release('b1:act_3', null, { blockedUntil: now + 1_000, nextAt: -1 }, now);
    expect(await worker.tryAcquire('b1:act_3', { exclusive: false, lockMs: 1000, now })).toEqual({
      ok: false,
      waitMs: 5_000,
      reason: 'limited',
    });
    expect(
      (await worker.tryAcquire('b1:act_3', { exclusive: false, lockMs: 1000, now: now + 5_000 }))
        .ok,
    ).toBe(true);
    // The gate key does not stay in Redis for ever.
    const ttl = await redisA.pttl(`${prefix}:{b1:act_3}`);
    expect(ttl).toBeGreaterThan(0);
  });

  it('a slow-down pause is kept until the next response changes it', async () => {
    const now = Date.now();
    await api.release('b1:other', null, { blockedUntil: 0, nextAt: now + 1_500 }, now);
    expect(await worker.tryAcquire('b1:other', { exclusive: false, lockMs: 1000, now })).toEqual({
      ok: false,
      waitMs: 1_500,
      reason: 'limited',
    });
    // -1: a response without usage headers leaves it as it is; 0: usage is low again.
    await worker.release('b1:other', null, { blockedUntil: 0, nextAt: -1 }, now);
    expect((await api.tryAcquire('b1:other', { exclusive: false, lockMs: 1000, now })).ok).toBe(
      false,
    );
    await worker.release('b1:other', null, { blockedUntil: 0, nextAt: 0 }, now);
    expect((await api.tryAcquire('b1:other', { exclusive: false, lockMs: 1000, now })).ok).toBe(
      true,
    );
  });

  it('a lock left by a crashed call expires on its own', async () => {
    const now = Date.now();
    expect((await api.tryAcquire('b1:act_4', { exclusive: true, lockMs: 100, now })).ok).toBe(true);
    expect((await worker.tryAcquire('b1:act_4', { exclusive: true, lockMs: 100, now })).ok).toBe(
      false,
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(
      (await worker.tryAcquire('b1:act_4', { exclusive: true, lockMs: 100, now: Date.now() })).ok,
    ).toBe(true);
  });

  it('an ad account limit Meta reports to the API process stops the worker’s calls on it, not on others', async () => {
    const apiMeta = fixtureFetch({ act_1001001001: fixture('error-ad-account-limit') });
    const workerMeta = fixtureFetch({
      act_1001001001: fixture('ad-account-active'),
      act_1001001002: fixture('ad-account-active'),
    });
    const options = {
      config: TEST_CONFIG,
      businessKey: () => 'b2',
      sleep: () => Promise.resolve(),
    };
    const apiClient = createMetaClient({ ...options, fetch: apiMeta.fetch, limiter: api });
    const workerClient = createMetaClient({ ...options, fetch: workerMeta.fetch, limiter: worker });

    await expect(apiClient.get(TEST_TOKEN, 'act_1001001001')).rejects.toBeInstanceOf(MetaApiError);
    const refused = await workerClient
      .get(TEST_TOKEN, 'act_1001001001')
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(MetaApiError);
    expect((refused as MetaApiError).kind).toBe('rate_limited');
    expect((refused as MetaApiError).info.retryAfterSeconds).toBeGreaterThan(100);
    // The worker never called Meta for the blocked ad account, and the other one went through.
    await expect(workerClient.get(TEST_TOKEN, 'act_1001001002')).resolves.toMatchObject({
      account_status: 1,
    });
    expect(workerMeta.urls.map((url) => url.pathname)).toEqual(['/v27.0/act_1001001002']);
  });
});
