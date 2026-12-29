/**
 * Identity store, users / memberships / invitations and database error classification against the
 * real PostgreSQL (Week 1 plan day 3). Fails (does not skip) when the database is unreachable.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, type PrismaClient } from './client.js';
import { classifyDatabaseError } from './errors.js';
import {
  DEFAULT_BUSINESS_SETTINGS_KEY,
  createIdentityStore,
  LAST_SEEN_REFRESH_MS,
} from './identity.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from './seed-businesses.js';
import { forBusiness, TenantIsolationError } from './tenant.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Start Docker (pnpm infra:up) and create .env from .env.example.`,
    );
  }
  return value;
}

const prisma: PrismaClient = createPrismaClient({ connectionString: requireEnv('DATABASE_URL') });
const store = createIdentityStore(prisma);
const run = randomUUID().slice(0, 8);
const provider = `itest-${run}`;
const createdBusinessIds: string[] = [];

const identity = (n: string) => ({
  provider,
  providerUserId: `u-${n}`,
  email: `User.${n}.${run}@Example.com`,
  name: `User ${n}`,
});

beforeAll(async () => {
  await seedTestBusinesses(prisma);
});

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { provider }, select: { id: true } });
  const userIds = users.map((u) => u.id);
  await prisma.invitation.deleteMany({ where: { invitedByUserId: { in: userIds } } });
  await prisma.membership.deleteMany({ where: { userId: { in: userIds } } });
  // Businesses keep their append-only activity log (RESTRICT, day 6): soft delete them instead.
  await prisma.business.updateMany({
    where: { id: { in: createdBusinessIds } },
    data: { deletedAt: new Date() },
  });
  await prisma.user.deleteMany({ where: { provider } });
  await prisma.$disconnect();
});

describe('syncUser', () => {
  it('creates the users row with a lower-cased email, then returns the same row', async () => {
    const now = new Date();
    const user = await store.syncUser(identity('a'), now);
    expect(user).toMatchObject({
      provider,
      providerUserId: 'u-a',
      email: `user.a.${run}@example.com`,
      name: 'User a',
      lastSeenAt: now,
    });
    const again = await store.syncUser(identity('a'), new Date(now.getTime() + 1000));
    expect(again.id).toBe(user.id);
    // Not stale yet and nothing changed: no write.
    expect(again.updatedAt).toEqual(user.updatedAt);
  });

  it('updates email and name when they change, and last seen at most every 5 minutes', async () => {
    const start = new Date();
    const user = await store.syncUser(identity('b'), start);
    const renamed = await store.syncUser({ ...identity('b'), name: 'Renamed' }, start);
    expect(renamed).toMatchObject({ id: user.id, name: 'Renamed' });
    const later = new Date(start.getTime() + LAST_SEEN_REFRESH_MS);
    const seen = await store.syncUser({ ...identity('b'), name: 'Renamed' }, later);
    expect(seen.lastSeenAt).toEqual(later);
  });

  it('creates exactly one row when the first requests of a person arrive together', async () => {
    const users = await Promise.all(Array.from({ length: 5 }, () => store.syncUser(identity('c'))));
    expect(new Set(users.map((u) => u.id)).size).toBe(1);
    expect(await prisma.user.count({ where: { provider, providerUserId: 'u-c' } })).toBe(1);
  });

  it('getUser returns null for unknown and malformed IDs', async () => {
    expect(await store.getUser(randomUUID())).toBeNull();
    expect(await store.getUser('not-a-uuid')).toBeNull();
  });
});

describe('createBusinessWithOwner', () => {
  it('creates the business, the Owner membership and the default settings in one transaction', async () => {
    const owner = await store.syncUser(identity('owner'));
    const previous = await prisma.platformSetting.findUnique({
      where: { key: DEFAULT_BUSINESS_SETTINGS_KEY },
    });
    await prisma.platformSetting.upsert({
      where: { key: DEFAULT_BUSINESS_SETTINGS_KEY },
      create: { key: DEFAULT_BUSINESS_SETTINGS_KEY, value: { 'test.flag': { on: true } } },
      update: { value: { 'test.flag': { on: true } } },
    });
    try {
      const business = await store.createBusinessWithOwner(owner.id, {
        name: 'Owner Co',
        slug: `owner-co-${run}`,
        timezone: 'Asia/Singapore',
      });
      createdBusinessIds.push(business.id);
      expect(business).toMatchObject({
        name: 'Owner Co',
        timezone: 'Asia/Singapore',
        currency: 'INR',
      });
      const memberships = await prisma.membership.findMany({ where: { businessId: business.id } });
      expect(memberships).toMatchObject([{ userId: owner.id, role: 'owner', status: 'active' }]);
      const settings = await prisma.businessSetting.findMany({
        where: { businessId: business.id },
      });
      expect(settings).toMatchObject([{ key: 'test.flag', value: { on: true } }]);
      // Day 6: the business.created activity entry is written in the same transaction.
      const activity = await prisma.activityLog.findMany({ where: { businessId: business.id } });
      expect(activity).toMatchObject([
        {
          actorType: 'user',
          actorUserId: owner.id,
          action: 'business.created',
          entityType: 'business',
          entityId: business.id,
          requestId: 'direct-call',
          metadata: { name: 'Owner Co', ownerMembershipId: memberships[0]?.id },
        },
      ]);
    } finally {
      if (previous === null) {
        await prisma.platformSetting.delete({ where: { key: DEFAULT_BUSINESS_SETTINGS_KEY } });
      } else {
        await prisma.platformSetting.update({
          where: { key: DEFAULT_BUSINESS_SETTINGS_KEY },
          data: { value: previous.value ?? {} },
        });
      }
    }
  });

  it('rolls everything back when a step fails (duplicate slug → conflict)', async () => {
    const owner = await store.syncUser(identity('dup'));
    const error = await store
      .createBusinessWithOwner(owner.id, { name: 'Dup', slug: BUSINESS_A.slug })
      .catch((e: unknown) => e);
    expect(classifyDatabaseError(error)).toBe('conflict');
    expect(await prisma.membership.count({ where: { userId: owner.id } })).toBe(0);
  });
});

describe('listBusinessesForUser', () => {
  it("lists only the user's active memberships in businesses that are not deleted", async () => {
    const user = await store.syncUser(identity('lister'));
    const other = await store.syncUser(identity('other'));
    const active = await store.createBusinessWithOwner(user.id, {
      name: 'Mine',
      slug: `mine-${run}`,
    });
    const deleted = await store.createBusinessWithOwner(user.id, {
      name: 'Gone',
      slug: `gone-${run}`,
    });
    const foreign = await store.createBusinessWithOwner(other.id, {
      name: 'Theirs',
      slug: `theirs-${run}`,
    });
    createdBusinessIds.push(active.id, deleted.id, foreign.id);
    await prisma.business.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });
    await prisma.membership.create({
      data: { businessId: BUSINESS_B.id, userId: user.id, role: 'viewer', status: 'removed' },
    });
    try {
      expect(await store.listBusinessesForUser(user.id)).toEqual([
        {
          businessId: active.id,
          name: 'Mine',
          slug: `mine-${run}`,
          role: 'owner',
          deletionDueAt: null,
        },
      ]);
      expect(await store.listBusinessesForUser('nope')).toEqual([]);
    } finally {
      await prisma.membership.deleteMany({ where: { businessId: BUSINESS_B.id, userId: user.id } });
    }
  });
});

describe('memberships and invitations through the tenant client', () => {
  it("never shows another business's memberships or invitations; users are not reachable", async () => {
    const inviter = await store.syncUser(identity('inviter'));
    const memberB = await prisma.membership.create({
      data: { businessId: BUSINESS_B.id, userId: inviter.id, role: 'admin' },
    });
    const invitationB = await prisma.invitation.create({
      data: {
        businessId: BUSINESS_B.id,
        email: `x.${run}@example.com`,
        role: 'editor',
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 60_000),
        invitedByUserId: inviter.id,
      },
    });
    try {
      const asA = forBusiness(prisma, BUSINESS_A.id);
      expect(await asA.membership.findMany({ where: { userId: inviter.id } })).toEqual([]);
      expect(await asA.invitation.findFirst({ where: { id: invitationB.id } })).toBeNull();
      const notFound = await asA.membership
        .update({ where: { id: memberB.id }, data: { role: 'owner' } })
        .catch((e: unknown) => e);
      expect(classifyDatabaseError(notFound)).toBe('not_found');
      expect((await prisma.membership.findUniqueOrThrow({ where: { id: memberB.id } })).role).toBe(
        'admin',
      );

      // The type hides the global `user` delegate; the runtime refuses it too.
      const untyped = asA as unknown as { user: { findMany(): Promise<unknown> } };
      await expect(untyped.user.findMany()).rejects.toThrow(TenantIsolationError);

      expect(await store.findInvitationBusinessId(invitationB.id)).toBe(BUSINESS_B.id);
      expect(await store.findInvitationBusinessId(randomUUID())).toBeNull();
      expect(await store.findInvitationBusinessId('x')).toBeNull();
    } finally {
      await prisma.invitation.delete({ where: { id: invitationB.id } });
      await prisma.membership.delete({ where: { id: memberB.id } });
    }
  });

  it('allows one membership per user per business (unique violation → conflict)', async () => {
    const user = await store.syncUser(identity('twice'));
    await prisma.membership.create({
      data: { businessId: BUSINESS_A.id, userId: user.id, role: 'viewer' },
    });
    try {
      const error = await prisma.membership
        .create({ data: { businessId: BUSINESS_A.id, userId: user.id, role: 'editor' } })
        .catch((e: unknown) => e);
      expect(classifyDatabaseError(error)).toBe('conflict');
    } finally {
      await prisma.membership.deleteMany({ where: { businessId: BUSINESS_A.id, userId: user.id } });
    }
  });

  it('a user with memberships cannot be deleted (ON DELETE RESTRICT)', async () => {
    const user = await store.syncUser(identity('restrict'));
    await prisma.membership.create({
      data: { businessId: BUSINESS_A.id, userId: user.id, role: 'viewer' },
    });
    try {
      await expect(prisma.user.delete({ where: { id: user.id } })).rejects.toThrow();
    } finally {
      await prisma.membership.deleteMany({ where: { businessId: BUSINESS_A.id, userId: user.id } });
    }
  });
});

describe('classifyDatabaseError', () => {
  it('reports an unreachable database as unavailable', async () => {
    const down = createPrismaClient({
      connectionString: 'postgresql://u:p@127.0.0.1:1/none',
      connectionTimeoutMs: 500,
    });
    const error = await down.user.findFirst().catch((e: unknown) => e);
    expect(classifyDatabaseError(error)).toBe('unavailable');
    await down.$disconnect();
  });

  it('ignores errors that are not from the database', () => {
    expect(classifyDatabaseError(new Error('x'))).toBeUndefined();
    expect(classifyDatabaseError(undefined)).toBeUndefined();
  });
});

describe('classifyDatabaseError: overload and adapter errors', () => {
  it('a full pool (connect timeout) is unavailable, not a bug', async () => {
    const small = createPrismaClient({
      connectionString: requireEnv('DATABASE_URL'),
      poolMax: 1,
      // Also for the first connection, which takes a while on a busy machine.
      connectionTimeoutMs: 1_500,
    });
    const [held, free] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const hold = small
      .$transaction(async (tx) => {
        await tx.platformSetting.findFirst();
        held.resolve(undefined);
        await free.promise;
      })
      .catch(held.reject);
    await held.promise;
    const error = await small.user.findFirst().catch((e: unknown) => e);
    free.resolve(undefined);
    expect(classifyDatabaseError(error)).toBe('unavailable');
    await hold;
    await small.$disconnect();
  });

  it('reads the pg adapter error kinds and SQLSTATEs', () => {
    const adapterError = (cause: object) =>
      Object.assign(new Error('x'), { name: 'DriverAdapterError', cause });
    expect(classifyDatabaseError(adapterError({ kind: 'TooManyConnections' }))).toBe('unavailable');
    expect(classifyDatabaseError(adapterError({ kind: 'postgres', originalCode: '57P03' }))).toBe(
      'unavailable',
    );
    expect(classifyDatabaseError(adapterError({ kind: 'TransactionWriteConflict' }))).toBe(
      'conflict',
    );
    expect(classifyDatabaseError(adapterError({ kind: 'postgres', originalCode: '40P01' }))).toBe(
      'conflict',
    );
    expect(classifyDatabaseError(adapterError({ kind: 'ColumnNotFound' }))).toBeUndefined();
    expect(classifyDatabaseError(new Error('Connection terminated unexpectedly'))).toBe(
      'unavailable',
    );
    expect(classifyDatabaseError(new TypeError('Connection terminated'))).toBeUndefined();
  });
});
