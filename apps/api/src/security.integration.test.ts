/**
 * Day 7 security pass, through the real app (CLAUDE.md rule 14; Week 1 plan day 7):
 * - general rate limits by IP (before sign-in) and by user (after it), with Retry-After;
 * - /health and /ready are never rate-limited (Render polls them);
 * - a store outage lets general limits through (fail open), unlike the invitation limits;
 * - 'trust proxy' (TRUST_PROXY_HOPS): a client cannot choose its own IP with X-Forwarded-For;
 * - API responses are never cached (Cache-Control: no-store).
 */
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { RateLimitStore } from './auth/rate-limit.js';
import { createHarness, expectError, type Harness } from './test/accounts-harness.js';

const harnesses: Harness[] = [];
function harness(options: Parameters<typeof createHarness>[0]) {
  const h = createHarness(options);
  harnesses.push(h);
  return h;
}
afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((h) => h.close()));
});

describe('general rate limit by IP', () => {
  it('limits every API route by client IP, before sign-in, with Retry-After', async () => {
    const h = harness({ generalRateLimits: { perIpPerMinute: 3, perUserPerMinute: 1000 } });
    // Without a token: the IP limit runs before authenticate, so token checks are limited too.
    for (let i = 0; i < 3; i += 1) {
      expectError(await request(h.app).get('/api/v1/me'), 401, 'UNAUTHENTICATED');
    }
    const limited = await request(h.app).get('/api/v1/me');
    expectError(limited, 429, 'RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // Health and readiness are not limited.
    expect((await request(h.app).get('/api/v1/health')).status).toBe(200);
    expect((await request(h.app).get('/api/v1/ready')).status).toBe(200);
  });

  it('lets requests through when the store is down (fail open)', async () => {
    const down: RateLimitStore = { hit: () => Promise.reject(new Error('redis down')) };
    const h = harness({
      rateLimits: down,
      generalRateLimits: { perIpPerMinute: 1, perUserPerMinute: 1 },
    });
    const user = h.user('fail-open');
    for (let i = 0; i < 3; i += 1) {
      const res = await request(h.app)
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${user.token}`);
      expect(res.status).toBe(200);
    }
  });
});

describe('general rate limit by user', () => {
  it('limits each signed-in user separately', async () => {
    const h = harness({ generalRateLimits: { perIpPerMinute: 1000, perUserPerMinute: 2 } });
    const a = h.user('limit-a');
    const b = h.user('limit-b');
    const me = (token: string) =>
      request(h.app).get('/api/v1/me').set('Authorization', `Bearer ${token}`);
    expect((await me(a.token)).status).toBe(200);
    expect((await me(a.token)).status).toBe(200);
    expectError(await me(a.token), 429, 'RATE_LIMITED');
    expect((await me(b.token)).status).toBe(200);
  });

  it('applies to business routes too', async () => {
    const h = harness({ generalRateLimits: { perIpPerMinute: 1000, perUserPerMinute: 2 } });
    const owner = h.user('limit-owner');
    const business = await request(h.app)
      .post('/api/v1/businesses')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Rate limit' });
    expect(business.status).toBe(201);
    const id = (business.body as { id: string }).id;
    expect(
      (
        await request(h.app)
          .get(`/api/v1/businesses/${id}`)
          .set('Authorization', `Bearer ${owner.token}`)
      ).status,
    ).toBe(200);
    expectError(
      await request(h.app)
        .get(`/api/v1/businesses/${id}/members`)
        .set('Authorization', `Bearer ${owner.token}`),
      429,
      'RATE_LIMITED',
    );
  });
});

describe('trust proxy (TRUST_PROXY_HOPS)', () => {
  const limits = { perIpPerMinute: 2, perUserPerMinute: 1000 };
  const asClient = (h: Harness, forwardedFor: string) =>
    request(h.app).get('/api/v1/me').set('X-Forwarded-For', forwardedFor);

  it('with one hop, uses the address our proxy added, not one the client sent', async () => {
    const h = harness({ generalRateLimits: limits, trustProxyHops: 1 });
    // The client sends a different fake first entry each time; the proxy appends the real address.
    expect((await asClient(h, '1.1.1.1, 203.0.113.7')).status).toBe(401);
    expect((await asClient(h, '2.2.2.2, 203.0.113.7')).status).toBe(401);
    expectError(await asClient(h, '3.3.3.3, 203.0.113.7'), 429, 'RATE_LIMITED');
    // Another real client has its own counter.
    expect((await asClient(h, '198.51.100.9')).status).toBe(401);
  });

  it('with no trusted proxy (local), ignores X-Forwarded-For entirely', async () => {
    const h = harness({ generalRateLimits: limits });
    expect((await asClient(h, '198.51.100.1')).status).toBe(401);
    expect((await asClient(h, '198.51.100.2')).status).toBe(401);
    expectError(await asClient(h, '198.51.100.3'), 429, 'RATE_LIMITED');
  });
});

describe('caching', () => {
  it('marks API responses no-store', async () => {
    const h = harness({});
    const user = h.user('cache');
    const res = await request(h.app).get('/api/v1/me').set('Authorization', `Bearer ${user.token}`);
    expect(res.headers['cache-control']).toBe('no-store');
    const missing = await request(h.app).get('/api/v1/nope');
    expect(missing.headers['cache-control']).toBe('no-store');
  });
});
