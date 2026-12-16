/** Unit tests for requireRecentLogin, requirePermission and the rate limiter (no database). */
import {
  ForbiddenError,
  RateLimitedError,
  runWithContext,
  ServiceUnavailableError,
} from '@marketing-os/core';
import express, { type Request } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createErrorHandler } from '../middleware/errors.js';
import { setAuth } from './auth-state.js';
import { createMemoryRateLimitStore, rateLimit, type RateLimitStore } from './rate-limit.js';
import { assertRecentLogin } from './require-recent-login.js';
import { requirePermission } from './require-permission.js';

const NOW = Date.UTC(2026, 11, 16, 6, 0, 0);

function reqWith(lastSignInAt: Date | null): Request {
  // A bare object stands in for the request: only its identity (WeakMap key) matters here.
  const req = {} as unknown as Request;
  setAuth(req, { userId: 'u', email: 'u@example.com', name: null, lastSignInAt });
  return req;
}

describe('requireRecentLogin (10 minutes)', () => {
  it('passes within 10 minutes and refuses after, or when unknown', () => {
    expect(() => {
      assertRecentLogin(reqWith(new Date(NOW - 10 * 60_000)), 10, NOW);
    }).not.toThrow();
    for (const at of [new Date(NOW - 10 * 60_000 - 1), null, new Date(NOW + 5 * 60_000)]) {
      try {
        assertRecentLogin(reqWith(at), 10, NOW);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(ForbiddenError);
        expect((error as ForbiddenError).details).toEqual({
          reason: 'reauth_required',
          maxAgeMinutes: 10,
        });
      }
    }
  });
});

describe('requirePermission', () => {
  const database = { forBusiness: () => ({}) as never };
  const appFor = (role: 'owner' | 'viewer') => {
    const app = express();
    app.use((_req, _res, next) => {
      runWithContext(
        {
          requestId: 'req-test-0001',
          actorType: 'user',
          database,
          businessId: '01980000-0000-7000-8000-00000000000a',
          role,
        },
        next,
      );
    });
    app.get('/x', requirePermission('business.settings'), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(createErrorHandler());
    return app;
  };

  it('allows a role with the permission and refuses one without (403)', async () => {
    expect((await request(appFor('owner')).get('/x')).status).toBe(200);
    const res = await request(appFor('viewer')).get('/x');
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      error: { code: 'FORBIDDEN', details: { reason: 'role_not_allowed' } },
    });
  });
});

describe('rateLimit', () => {
  const rule = { name: 't', windowMs: 1000, maxPerUser: 2, maxPerIp: 3 };

  async function hit(store: RateLimitStore, userId: string) {
    const req = { ip: '10.0.0.1' } as unknown as Request;
    setAuth(req, { userId, email: 'x@example.com', name: null, lastSignInAt: null });
    const headers: Record<string, string> = {};
    const res = { setHeader: (k: string, v: string) => (headers[k] = v) } as never;
    let passed = false;
    await rateLimit(store, rule)(req, res, () => {
      passed = true;
    });
    return { passed, headers };
  }

  it('limits per user and per IP within a window, then resets', async () => {
    let now = NOW;
    const store = createMemoryRateLimitStore(() => now);
    expect((await hit(store, 'a')).passed).toBe(true);
    expect((await hit(store, 'a')).passed).toBe(true);
    await expect(hit(store, 'a')).rejects.toBeInstanceOf(RateLimitedError);
    // Same IP, other user: the IP limit (3) is reached with this 4th hit.
    await expect(hit(store, 'b')).rejects.toBeInstanceOf(RateLimitedError);
    now += 1001;
    expect((await hit(store, 'a')).passed).toBe(true);
  });

  it('fails closed with 503 when the store is down', async () => {
    const down: RateLimitStore = { hit: () => Promise.reject(new Error('redis down')) };
    await expect(hit(down, 'a')).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});
