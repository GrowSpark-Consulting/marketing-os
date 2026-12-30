/**
 * Staging test data (day 7): seed and cleanup against the real local PostgreSQL, with a fake Clerk
 * directory (never the network), and the guards that keep them off production.
 */
import { randomUUID } from 'node:crypto';
import { createAi, createFakeProvider } from '@marketing-os/ai';
import { withPrivateAiPause } from '@marketing-os/ai/testing';
import {
  CLERK_PROVIDER,
  createLogger,
  noopErrorReporter,
  runWithContext,
  getContext,
  type ClerkDirectory,
  type ClerkDirectoryUser,
} from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { createApprovals, createGateway, defaultActionRegistry } from '@marketing-os/gateway';
import { afterAll, describe, expect, it } from 'vitest';
import { createMemoryRateLimitStore } from '../auth/rate-limit.js';
import { requireEnv } from '../test/accounts-harness.js';
import {
  assertTestDataTarget,
  BUSINESS_A_NAME,
  BUSINESS_B_NAME,
  cleanupTestData,
  parseTestUsers,
  seedTestData,
  TestDataRefusedError,
  type TestUserEmails,
} from './test-data.js';

const run = randomUUID().slice(0, 8);
const emails: TestUserEmails = {
  owner: `owner.${run}@example.com`,
  admin: `admin.${run}@example.com`,
  editor: `editor.${run}@example.com`,
  viewer: `viewer.${run}@example.com`,
  ownerB: `owner-b.${run}@example.com`,
};
const clerkUsers: ClerkDirectoryUser[] = Object.entries(emails).map(([seat, email]) => ({
  provider: CLERK_PROVIDER,
  providerUserId: `user_seed_${run}_${seat}`,
  email,
  name: `Test ${seat}`,
}));
const directory: ClerkDirectory = {
  findByEmails: (wanted) =>
    Promise.resolve(clerkUsers.filter((u) => wanted.map((w) => w.toLowerCase()).includes(u.email))),
};

const database = createDatabase({ connectionString: requireEnv('DATABASE_URL') });
const ai = createAi({
  database: withPrivateAiPause(database),
  provider: createFakeProvider(),
  logger: createLogger({ level: 'silent' }),
  errorReporter: noopErrorReporter,
  rateLimits: createMemoryRateLimitStore(),
});
const actions = defaultActionRegistry(ai);
const deps = {
  database,
  identity: database.identity,
  directory,
  gateway: createGateway({ platform: database.platform, actions }),
  approvals: createApprovals({ database, platform: database.platform, actions }),
};

afterAll(() => database.close());

function inBusiness<T>(businessId: string, fn: () => Promise<T>) {
  return runWithContext(
    { requestId: `t-${randomUUID()}`, actorType: 'system', database, businessId },
    fn,
  );
}

describe('guards', () => {
  it('runs on local, on staging only with --confirm staging, never in production', () => {
    expect(() => {
      assertTestDataTarget('local', []);
    }).not.toThrow();
    expect(() => {
      assertTestDataTarget('staging', ['--confirm', 'staging']);
    }).not.toThrow();
    expect(() => {
      assertTestDataTarget('staging', []);
    }).toThrow(TestDataRefusedError);
    expect(() => {
      assertTestDataTarget('staging', ['--confirm', 'production']);
    }).toThrow(TestDataRefusedError);
    expect(() => {
      assertTestDataTarget('production', ['--confirm', 'staging']);
    }).toThrow(TestDataRefusedError);
  });

  it('needs every seat with a different email', () => {
    expect(
      parseTestUsers('owner=A@x.io,admin=b@x.io,editor=c@x.io,viewer=d@x.io,ownerB=e@x.io'),
    ).toEqual({
      owner: 'a@x.io',
      admin: 'b@x.io',
      editor: 'c@x.io',
      viewer: 'd@x.io',
      ownerB: 'e@x.io',
    });
    expect(() => parseTestUsers('owner=a@x.io')).toThrow(/missing: admin/);
    expect(() =>
      parseTestUsers('owner=a@x.io,admin=a@x.io,editor=c@x.io,viewer=d@x.io,ownerB=e@x.io'),
    ).toThrow(/different email/);
    expect(() =>
      parseTestUsers(
        'owner=a@x.io,admin=b@x.io,editor=c@x.io,viewer=d@x.io,ownerB=e@x.io,god=f@x.io',
      ),
    ).toThrow(/unknown seats: god/);
  });
});

describe('seed and cleanup', () => {
  it('refuses when a test user is not in Clerk', async () => {
    await expect(
      seedTestData({ ...deps, directory: { findByEmails: () => Promise.resolve([]) } }, emails),
    ).rejects.toThrow(/not in Clerk/);
  });

  it('seeds two businesses, every role, a pending approval; running again reuses them', async () => {
    const first = await seedTestData(deps, emails);
    const second = await seedTestData(deps, emails);
    expect(second.businessA).toBe(first.businessA);
    expect(second.businessB).toBe(first.businessB);
    expect(second.pendingApprovalId).toBe(first.pendingApprovalId);

    const ownerBusinesses = await database.identity.listBusinessesForUser(first.users.owner.userId);
    expect(ownerBusinesses).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: BUSINESS_A_NAME, role: 'owner' })]),
    );
    expect(ownerBusinesses.some((b) => b.businessId === first.businessB)).toBe(false);
    for (const [seat, role] of [
      ['admin', 'admin'],
      ['editor', 'editor'],
      ['viewer', 'viewer'],
    ] as const) {
      const mine = await database.identity.listBusinessesForUser(first.users[seat].userId);
      expect(mine).toEqual([expect.objectContaining({ businessId: first.businessA, role })]);
    }
    const ownerB = await database.identity.listBusinessesForUser(first.users.ownerB.userId);
    expect(ownerB).toEqual([
      expect.objectContaining({
        businessId: first.businessB,
        name: BUSINESS_B_NAME,
        role: 'owner',
      }),
    ]);

    await inBusiness(first.businessA, async () => {
      const approval = await getContext().db.approval.findFirst({
        where: { id: first.pendingApprovalId },
      });
      expect(approval?.status).toBe('pending');
      const added = await getContext().db.activityLog.count({ where: { action: 'member.added' } });
      expect(added).toBe(3);
      const notified = await getContext().db.notification.count();
      expect(notified).toBeGreaterThanOrEqual(2);
    });
  });

  it('cleanup soft-deletes only the test businesses of test users, then seed starts fresh', async () => {
    const before = await seedTestData(deps, emails);
    // A business of a test user without the prefix is never touched.
    const kept = await database.identity.createBusinessWithOwner(before.users.owner.userId, {
      name: `Real business ${run}`,
      slug: `real-${run}`,
    });
    const result = await cleanupTestData(deps, emails);
    expect(result.deleted.map((b) => b.id).sort()).toEqual(
      [before.businessA, before.businessB].sort(),
    );
    const ownerNow = await database.identity.listBusinessesForUser(before.users.owner.userId);
    expect(ownerNow.map((b) => b.businessId)).toEqual([kept.id]);
    await inBusiness(before.businessA, async () => {
      const business = await getContext().db.business.findFirst({});
      expect(business?.deletedAt).toBeInstanceOf(Date);
      expect(business?.status).toBe('suspended');
      expect(
        await getContext().db.activityLog.count({ where: { action: 'business.deleted' } }),
      ).toBe(1);
    });

    const after = await seedTestData(deps, emails);
    expect(after.businessA).not.toBe(before.businessA);
    expect((await cleanupTestData(deps, emails)).deleted).toHaveLength(2);
  });
});
