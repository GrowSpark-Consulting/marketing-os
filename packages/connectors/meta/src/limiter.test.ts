/**
 * The per-ad-account limiter (Week 3 plan day 15; D23, day 15 section) with recorded usage headers:
 * near the limit an ad account slows down, over the limit it backs off and is retried later, and the
 * other ad accounts keep going. These use the memory limiter; limiter.integration.test.ts runs the
 * same gates and locks in Redis, shared by two processes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  BLOCK_WITHOUT_HINT_MS,
  connectRedisMetaLimiter,
  createMemoryMetaLimiter,
  createMetaClient,
  createRedisMetaLimiter,
  limitKeyOf,
  MetaApiError,
  slowDownMsFor,
  type FetchLike,
  type MetaClientOptions,
  type MetaRateLimiter,
} from './index.js';
import {
  blockRealFetch,
  fixture,
  fixtureFetch,
  respond,
  TEST_CONFIG,
  TEST_TOKEN,
  type Recorded,
} from './test-support.js';

beforeAll(() => {
  blockRealFetch();
});

const BUSY = 'act_1001001001';
const QUIET = 'act_1001001002';

function setup(
  routes: Record<string, Recorded | Recorded[]>,
  extra: Partial<MetaClientOptions> = {},
) {
  const recorded = fixtureFetch(routes);
  const sleeps: number[] = [];
  const clock = { now: 1_700_000_000_000 };
  const limiter = extra.limiter ?? createMemoryMetaLimiter();
  const client = createMetaClient({
    config: TEST_CONFIG,
    fetch: recorded.fetch,
    now: () => clock.now,
    sleep: (ms) => {
      sleeps.push(ms);
      clock.now += ms;
      return Promise.resolve();
    },
    businessKey: () => 'business-1',
    ...extra,
    limiter,
  });
  const called = (path: string) =>
    recorded.urls.filter((url) => url.pathname === `/v27.0/${path}`).length;
  return { client, sleeps, clock, limiter, called };
}

async function failure(promise: Promise<unknown>): Promise<MetaApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MetaApiError) return error;
    throw error;
  }
  throw new Error('Expected a MetaApiError');
}

describe('limiter keys', () => {
  it('gives each ad account of each business its own key; other calls share the business key', () => {
    expect(limitKeyOf('act_1001001001', 'b1')).toEqual({
      key: 'b1:act_1001001001',
      exclusive: true,
    });
    expect(limitKeyOf('act_1001001001/adspixels', 'b1')).toEqual({
      key: 'b1:act_1001001001',
      exclusive: true,
    });
    expect(limitKeyOf('act_1001001001', 'b2').key).toBe('b2:act_1001001001');
    expect(limitKeyOf('me/permissions', 'b1')).toEqual({ key: 'b1:other', exclusive: false });
    expect(limitKeyOf('2001001001', 'b1')).toEqual({ key: 'b1:other', exclusive: false });
    expect(limitKeyOf('act_1001001001', undefined).key).toBe('none:act_1001001001');
    // Not an ad account path.
    expect(limitKeyOf('act_abc', 'b1').key).toBe('b1:other');
  });

  it('slows down in proportion above 80 %', () => {
    expect(slowDownMsFor(50)).toBe(0);
    expect(slowDownMsFor(80)).toBe(0);
    expect(slowDownMsFor(90)).toBe(1000);
    expect(slowDownMsFor(95)).toBe(1500);
    expect(slowDownMsFor(100)).toBe(2000);
    expect(slowDownMsFor(250)).toBe(2000);
  });
});

describe('recorded usage headers', () => {
  it('near the limit the busy ad account slows down; another ad account does not wait', async () => {
    const { client, sleeps } = setup({
      [BUSY]: [fixture('usage-ad-account-high'), fixture('ad-account-active')],
      [QUIET]: fixture('ad-account-active'),
    });
    await client.get(TEST_TOKEN, BUSY);
    expect(sleeps).toEqual([]);
    // 90 % business-use-case usage on the busy account: its next call waits 1 s, the other's does not.
    await client.get(TEST_TOKEN, QUIET);
    expect(sleeps).toEqual([]);
    await client.get(TEST_TOKEN, BUSY);
    expect(sleeps).toEqual([1000]);
  });

  it('over the limit the ad account backs off, fails fast while blocked, and works again after the reset', async () => {
    const { client, clock, called } = setup({
      [BUSY]: [fixture('error-ad-account-limit'), fixture('ad-account-active')],
      [QUIET]: fixture('ad-account-active'),
    });
    const first = await failure(client.get(TEST_TOKEN, BUSY));
    expect(first.kind).toBe('rate_limited');
    // Meta: estimated_time_to_regain_access 2 (minutes), reset_time_duration 120 (seconds).
    expect(first.info.retryAfterSeconds).toBe(120);

    // While blocked, a call on the busy ad account does not reach Meta at all: it is retried later.
    const blocked = await failure(client.get(TEST_TOKEN, BUSY));
    expect(blocked.kind).toBe('rate_limited');
    expect(blocked.info.retryAfterSeconds).toBe(120);
    expect(called(BUSY)).toBe(1);

    // The other ad account keeps going.
    await expect(client.get(TEST_TOKEN, QUIET)).resolves.toMatchObject({ account_status: 1 });

    clock.now += 120_000;
    await expect(client.get(TEST_TOKEN, BUSY)).resolves.toMatchObject({ account_status: 1 });
    expect(called(BUSY)).toBe(2);
  });

  it('a limit that fits in the wait budget is waited out and the call is retried', async () => {
    const { client, sleeps, called } = setup(
      { [BUSY]: [fixture('error-ad-account-limit'), fixture('ad-account-active')] },
      { maxWaitMs: 180_000 },
    );
    await expect(client.get(TEST_TOKEN, BUSY)).resolves.toMatchObject({ account_status: 1 });
    expect(sleeps).toEqual([120_000]);
    expect(called(BUSY)).toBe(2);
  });

  it('a limit on one business’s ad account does not block another business', async () => {
    const limiter = createMemoryMetaLimiter();
    const routes = {
      [BUSY]: [fixture('error-ad-account-limit'), fixture('ad-account-active')],
    };
    const one = setup(routes, { limiter, businessKey: () => 'business-1' });
    const two = setup(
      { [BUSY]: fixture('ad-account-active') },
      { limiter, businessKey: () => 'business-2' },
    );
    expect((await failure(one.client.get(TEST_TOKEN, BUSY))).kind).toBe('rate_limited');
    await expect(two.client.get(TEST_TOKEN, BUSY)).resolves.toMatchObject({ account_status: 1 });
    expect(two.sleeps).toEqual([]);
  });

  it('the app-wide limit (X-App-Usage at 100 %) stops every call until it decays', async () => {
    const { client, clock, called } = setup({
      [BUSY]: fixture('usage-app-limit'),
      [QUIET]: fixture('ad-account-active'),
    });
    await client.get(TEST_TOKEN, BUSY);
    const stopped = await failure(client.get(TEST_TOKEN, QUIET));
    expect(stopped.kind).toBe('rate_limited');
    expect(stopped.info.retryAfterSeconds).toBe(BLOCK_WITHOUT_HINT_MS / 1000);
    expect(called(QUIET)).toBe(0);
    clock.now += BLOCK_WITHOUT_HINT_MS;
    await expect(client.get(TEST_TOKEN, QUIET)).resolves.toMatchObject({ account_status: 1 });
  });

  it('an app-level error code (4) closes the app gate, not just the ad account', async () => {
    const appLimit: Recorded = {
      status: 400,
      body: { error: { code: 4, type: 'OAuthException', message: '(recorded)' } },
    };
    const { client, called } = setup({ [BUSY]: appLimit, [QUIET]: fixture('ad-account-active') });
    expect((await failure(client.get(TEST_TOKEN, BUSY))).kind).toBe('rate_limited');
    expect((await failure(client.get(TEST_TOKEN, QUIET))).kind).toBe('rate_limited');
    expect(called(QUIET)).toBe(0);
  });
});

describe('one call per ad account at a time', () => {
  it('a second call on the same ad account waits for the first; another ad account runs meanwhile', async () => {
    const inFlight = new Map<string, number>();
    const most = new Map<string, number>();
    const order: string[] = [];
    let finishFirst: (() => void) | undefined;
    const fetch: FetchLike = (input) => {
      const path = new URL(input).pathname.replace('/v27.0/', '');
      order.push(path);
      inFlight.set(path, (inFlight.get(path) ?? 0) + 1);
      most.set(path, Math.max(most.get(path) ?? 0, inFlight.get(path) ?? 0));
      const done = () => {
        inFlight.set(path, (inFlight.get(path) ?? 1) - 1);
        return respond(fixture('ad-account-active'));
      };
      if (path === BUSY && finishFirst === undefined && order.length === 1) {
        return new Promise((resolve) => {
          finishFirst = () => {
            resolve(done());
          };
        });
      }
      return Promise.resolve(done());
    };
    const sleeps: number[] = [];
    let clock = 1_700_000_000_000;
    const client = createMetaClient({
      config: TEST_CONFIG,
      fetch,
      now: () => clock,
      // The first call finishes while the second one is waiting for the lock.
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
        finishFirst?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
      businessKey: () => 'business-1',
    });

    const first = client.get(TEST_TOKEN, BUSY);
    const second = client.get(TEST_TOKEN, BUSY);
    const other = client.get(TEST_TOKEN, QUIET);
    await Promise.all([first, second, other]);

    expect(most.get(BUSY)).toBe(1);
    // The other ad account was called while the busy one's first call was still running.
    expect(order).toEqual([BUSY, QUIET, BUSY]);
    // The second call polled for the lock (at most 200 ms at a time).
    expect(sleeps.length).toBeGreaterThan(0);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(200);
  });

  it('a lock left by a crashed call expires after lockMs', async () => {
    const limiter = createMemoryMetaLimiter();
    const taken = await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 1000, now: 0 });
    expect(taken.ok).toBe(true);
    expect(
      await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 1000, now: 500 }),
    ).toEqual({
      ok: false,
      waitMs: 500,
      reason: 'busy',
    });
    expect(
      (await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 1000, now: 1000 })).ok,
    ).toBe(true);
  });

  it('only the holder frees a lock, and a blocked time only moves later', async () => {
    const limiter = createMemoryMetaLimiter();
    const taken = await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 10_000, now: 0 });
    if (!taken.ok) throw new Error('expected the lock');
    await limiter.release('b:act_1', 'someone-else', { blockedUntil: 0, nextAt: -1 }, 0);
    expect(
      (await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 10_000, now: 1 })).ok,
    ).toBe(false);
    await limiter.release('b:act_1', taken.token, { blockedUntil: 5_000, nextAt: -1 }, 1);
    await limiter.release('b:act_1', null, { blockedUntil: 2_000, nextAt: -1 }, 1);
    expect(
      await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 10_000, now: 1_000 }),
    ).toEqual({
      ok: false,
      waitMs: 4_000,
      reason: 'limited',
    });
  });
});

describe('Redis limiter fallback', () => {
  it('uses a memory limiter (and reports it) when Redis fails, instead of blocking Meta calls', async () => {
    const errors: unknown[] = [];
    const limiter: MetaRateLimiter = createRedisMetaLimiter({
      redis: { eval: () => Promise.reject(new Error('connection refused')) },
      onError: (error) => errors.push(error),
    });
    const taken = await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 1000, now: 0 });
    expect(taken.ok).toBe(true);
    // The fallback still keeps one call per ad account in this process.
    expect(
      (await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 1000, now: 1 })).ok,
    ).toBe(false);
    await limiter.release(
      'b:act_1',
      taken.ok ? taken.token : null,
      { blockedUntil: 0, nextAt: 0 },
      2,
    );
    expect(
      (await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 1000, now: 3 })).ok,
    ).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('treats an unexpected script answer as a failure', async () => {
    const errors: unknown[] = [];
    const limiter = createRedisMetaLimiter({
      redis: { eval: () => Promise.resolve('nonsense') },
      onError: (error) => errors.push(error),
    });
    expect(
      (await limiter.tryAcquire('b:other', { exclusive: false, lockMs: 1000, now: 0 })).ok,
    ).toBe(true);
    expect(errors).toHaveLength(1);
  });

  it('a Redis that cannot be reached fails fast and the calls go on', async () => {
    const errors: unknown[] = [];
    // Port 1: nothing listens there, so the connection is refused at once.
    const limiter = connectRedisMetaLimiter('redis://127.0.0.1:1', (error) => errors.push(error));
    try {
      const started = Date.now();
      const taken = await limiter.tryAcquire('b:act_1', { exclusive: true, lockMs: 1000, now: 0 });
      expect(taken.ok).toBe(true);
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await limiter.close();
    }
  });
});
