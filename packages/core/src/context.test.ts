import { setTimeout as sleep } from 'node:timers/promises';
import type { TenantClient } from '@marketing-os/db';
import { describe, expect, it } from 'vitest';
import {
  ContextError,
  findContext,
  getContext,
  runWithContext,
  type TenantDatabase,
} from './context.js';

const A = '01980000-0000-7000-8000-00000000000a';
const B = '01980000-0000-7000-8000-00000000000b';

/** A stub database: forBusiness returns a marker object per business and validates like the real one. */
function stubDatabase(): TenantDatabase & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    forBusiness(businessId: string) {
      if (!/^[0-9a-f-]{36}$/i.test(businessId)) throw new Error('not a UUID');
      calls.push(businessId);
      return { $marker: businessId.toLowerCase() } as unknown as TenantClient;
    },
  };
}

describe('request and job context', () => {
  it('getContext throws outside a context; findContext returns undefined', () => {
    expect(() => getContext()).toThrow(ContextError);
    expect(findContext()).toBeUndefined();
  });

  it('holds request ID, user, business, role and actor type', () => {
    const database = stubDatabase();
    runWithContext({ requestId: 'req-1', actorType: 'user', database }, () => {
      const ctx = getContext();
      expect(ctx.requestId).toBe('req-1');
      expect(ctx.actorType).toBe('user');
      expect(ctx.userId).toBeUndefined();
      expect(ctx.businessId).toBeUndefined();
      ctx.setUser('user-1');
      ctx.setBusiness({ businessId: A, role: 'editor' });
      expect(getContext()).toMatchObject({ userId: 'user-1', businessId: A, role: 'editor' });
    });
  });

  it('ctx.db throws until a business is set, then returns the tenant client for that business', () => {
    const database = stubDatabase();
    runWithContext({ requestId: 'req-2', actorType: 'user', database }, () => {
      expect(() => getContext().db).toThrow(ContextError);
      expect(() => getContext().requireBusinessId()).toThrow(ContextError);
      getContext().setBusiness({ businessId: A, role: 'viewer' });
      const db = getContext().db as unknown as { $marker: string };
      expect(db.$marker).toBe(A);
      expect(getContext().db).toBe(getContext().db);
      expect(getContext().requireBusinessId()).toBe(A);
    });
  });

  it('a job context sets the business from its payload (rule 8)', () => {
    const database = stubDatabase();
    runWithContext(
      { requestId: 'job-1', actorType: 'system', database, businessId: B.toUpperCase() },
      () => {
        expect(getContext().businessId).toBe(B);
        expect((getContext().db as unknown as { $marker: string }).$marker).toBe(B);
      },
    );
  });

  it('the business cannot change once set', () => {
    const database = stubDatabase();
    runWithContext({ requestId: 'req-3', actorType: 'user', database, businessId: A }, () => {
      expect(() => {
        getContext().setBusiness({ businessId: B });
      }).toThrow(ContextError);
      expect(getContext().businessId).toBe(A);
      // Setting the same business again is harmless.
      getContext().setBusiness({ businessId: A.toUpperCase() });
      expect(getContext().businessId).toBe(A);
    });
  });

  it('the user and role cannot change once set', () => {
    const database = stubDatabase();
    runWithContext({ requestId: 'req-4', actorType: 'user', database }, () => {
      getContext().setUser('u1');
      expect(() => {
        getContext().setUser('u2');
      }).toThrow(ContextError);
      getContext().setBusiness({ businessId: A, role: 'admin' });
      expect(() => {
        getContext().setBusiness({ businessId: A, role: 'owner' });
      }).toThrow(ContextError);
    });
  });

  it('an invalid business ID is rejected by the database and leaves no business set', () => {
    const database = stubDatabase();
    runWithContext({ requestId: 'req-5', actorType: 'user', database }, () => {
      expect(() => {
        getContext().setBusiness({ businessId: 'nope' });
      }).toThrow();
      expect(getContext().businessId).toBeUndefined();
    });
  });

  it('a role without a business is refused; an empty request ID is refused', () => {
    const database = stubDatabase();
    expect(() => {
      runWithContext(
        { requestId: 'r', actorType: 'user', database, role: 'owner' },
        () => undefined,
      );
    }).toThrow(ContextError);
    expect(() => {
      runWithContext({ requestId: '', actorType: 'user', database }, () => undefined);
    }).toThrow(ContextError);
  });

  it('concurrent contexts never see each other (across awaits)', async () => {
    const database = stubDatabase();
    const seen = await Promise.all(
      [A, B].map((businessId, index) =>
        runWithContext(
          { requestId: `req-${index}`, actorType: 'user', database, businessId },
          async () => {
            await sleep(index === 0 ? 20 : 1);
            await Promise.resolve();
            return [getContext().requestId, getContext().businessId];
          },
        ),
      ),
    );
    expect(seen).toEqual([
      ['req-0', A],
      ['req-1', B],
    ]);
  });
});
