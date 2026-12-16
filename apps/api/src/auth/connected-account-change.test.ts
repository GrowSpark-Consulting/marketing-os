/** Connected-account changes need the Owner role and a recent sign-in (CLAUDE.md rule 12; D13). */
import { getContext, runWithContext, type TenantDatabase } from '@marketing-os/core';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { BUSINESS_ROUTES, assertRouteSpecs } from '../routes/business-routes.js';
import { setAuth } from './auth-state.js';
import {
  CONNECTED_ACCOUNT_CHANGE,
  requireConnectedAccountChange,
} from './connected-account-change.js';
import { assertRecentLogin } from './require-recent-login.js';

const NOW = Date.parse('2026-12-16T10:00:00Z');
const BUSINESS = '01980000-0000-7000-8000-0000000000aa';
const database: TenantDatabase = {
  forBusiness: () => ({}) as ReturnType<TenantDatabase['forBusiness']>,
};

function reqWith(lastSignInAt: Date | null): Request {
  // A bare object stands in for the request: only its identity (WeakMap key) matters here.
  const req = {} as unknown as Request;
  setAuth(req, { userId: 'u', email: 'u@example.com', name: null, lastSignInAt });
  return req;
}

function inUserContext<T>(fn: () => T): T {
  return runWithContext(
    {
      requestId: 'r',
      actorType: 'user',
      database,
      userId: 'u',
      businessId: BUSINESS,
      role: 'owner',
    },
    fn,
  );
}

describe('route registry: business.owner routes need a recent sign-in', () => {
  it('accepts the current registry and a route declared with CONNECTED_ACCOUNT_CHANGE', () => {
    expect(() => {
      assertRouteSpecs(BUSINESS_ROUTES);
    }).not.toThrow();
    expect(() => {
      assertRouteSpecs([
        {
          operation: 'connectMeta',
          method: 'POST',
          path: '/connections/meta',
          ...CONNECTED_ACCOUNT_CHANGE,
        },
      ]);
    }).not.toThrow();
  });

  it('refuses a business.owner route without recentLogin', () => {
    expect(() => {
      assertRouteSpecs([
        {
          operation: 'connectMeta',
          method: 'POST',
          path: '/connections/meta',
          permission: 'business.owner',
        },
      ]);
    }).toThrow(/recentLogin/);
  });

  it('every business.owner route in the registry sets recentLogin', () => {
    const routes: readonly { permission: string; recentLogin?: boolean }[] = BUSINESS_ROUTES;
    for (const route of routes.filter((r) => r.permission === 'business.owner')) {
      expect(route.recentLogin).toBe(true);
    }
  });

  it('requireConnectedAccountChange is permission then recent sign-in', () => {
    expect(requireConnectedAccountChange()).toHaveLength(2);
  });
});

describe('requireRecentLogin marks the context for the vault', () => {
  it('a passed check sets recentLoginVerified; a failed one does not', () => {
    inUserContext(() => {
      expect(() => {
        assertRecentLogin(reqWith(new Date(NOW - 11 * 60_000)), 10, NOW);
      }).toThrow();
      expect(getContext().recentLoginVerified).toBe(false);
      assertRecentLogin(reqWith(new Date(NOW - 60_000)), 10, NOW);
      expect(getContext().recentLoginVerified).toBe(true);
    });
  });

  it('each request starts unmarked', () => {
    inUserContext(() => {
      expect(getContext().recentLoginVerified).toBe(false);
    });
  });

  it('only a signed-in user context can be marked', () => {
    runWithContext({ requestId: 'r', actorType: 'system', database }, () => {
      expect(() => {
        getContext().markRecentLogin();
      }).toThrow(/signed-in user/);
    });
  });
});
