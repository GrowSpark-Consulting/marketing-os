/**
 * The day 6 tables against the real PostgreSQL (Week 1 plan day 6; D15, D16):
 * - `approvals`: the hand-written CHECKs (an AI request has a reason, a user request names its user,
 *   the decision fields match the status, a rejection has a note, payload is an object, details an
 *   array);
 * - `notifications`: links stay inside the app, entity type and ID come together, and the recipient
 *   is a member of the same business (composite foreign key, D12);
 * - the idempotency stores (business and user): claim, replay, mismatch, in progress, release, lock
 *   takeover and expiry, each scoped to its business and user.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, type PrismaClient } from './client.js';
import {
  businessIdempotencyStore,
  createUserIdempotencyStore,
  IDEMPOTENCY_LOCK_MS,
  IDEMPOTENCY_TTL_MS,
} from './idempotency.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from './seed-businesses.js';
import { forBusiness } from './tenant.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set. Start Docker (pnpm infra:up) and create .env.`);
  }
  return value;
}

const prisma: PrismaClient = createPrismaClient({ connectionString: requireEnv('DATABASE_URL') });
const run = randomUUID().slice(0, 8);
const FP1 = 'a'.repeat(64);
const FP2 = 'b'.repeat(64);

let userId: string;
let otherUserId: string;
let membershipA: string;
let membershipB: string;

async function createUser(label: string): Promise<string> {
  const user = await prisma.user.create({
    data: {
      provider: 'test',
      providerUserId: `gt-${label}-${run}`,
      email: `gt-${label}.${run}@example.com`,
    },
    select: { id: true },
  });
  return user.id;
}

function approval(overrides: Record<string, unknown> = {}) {
  return {
    businessId: BUSINESS_A.id,
    actionType: 'test.broadcast',
    title: 'Test',
    summary: 'Test approval',
    payload: { recipients: 1 },
    requestedByType: 'user' as const,
    requestedByUserId: userId,
    expiresAt: new Date(Date.now() + 60_000),
    correlationId: `corr-${run}`,
    ...overrides,
  };
}

function notification(overrides: Record<string, unknown> = {}) {
  return {
    businessId: BUSINESS_A.id,
    membershipId: membershipA,
    type: 'approval.requested',
    title: 'Approval needed',
    body: 'Test',
    ...overrides,
  };
}

beforeAll(async () => {
  await seedTestBusinesses(prisma);
  userId = await createUser('one');
  otherUserId = await createUser('two');
  membershipA = (
    await prisma.membership.create({
      data: { businessId: BUSINESS_A.id, userId, role: 'editor' },
      select: { id: true },
    })
  ).id;
  membershipB = (
    await prisma.membership.create({
      data: { businessId: BUSINESS_B.id, userId, role: 'editor' },
      select: { id: true },
    })
  ).id;
});

afterAll(() => prisma.$disconnect());

describe('approvals CHECKs', () => {
  it('accepts a valid pending approval', async () => {
    await expect(prisma.approval.create({ data: approval() })).resolves.toMatchObject({
      status: 'pending',
      details: [],
    });
  });

  it('refuses an AI request without a reason', async () => {
    const ai = { requestedByType: 'ai' as const };
    await expect(prisma.approval.create({ data: approval(ai) })).rejects.toThrow(
      /approvals_ai_reason_check/,
    );
    await expect(
      prisma.approval.create({ data: approval({ ...ai, reason: '   ' }) }),
    ).rejects.toThrow(/approvals_ai_reason_check/);
    await expect(
      prisma.approval.create({ data: approval({ ...ai, reason: 'Weekly offer' }) }),
    ).resolves.toBeDefined();
  });

  it('refuses a user request without its user', async () => {
    await expect(
      prisma.approval.create({ data: approval({ requestedByUserId: null }) }),
    ).rejects.toThrow(/approvals_user_requester_check/);
  });

  it('keeps the decision fields consistent with the status', async () => {
    const at = new Date();
    const cases: [string, Record<string, unknown>][] = [
      ['approved without a decider', { status: 'approved', decidedAt: at }],
      ['approved without a time', { status: 'approved', decidedByUserId: userId }],
      ['pending with a decider', { decidedByUserId: userId }],
      ['pending with a job', { jobId: 'action-x' }],
      ['expired without a time', { status: 'expired' }],
      ['cancelled without a time', { status: 'cancelled', decidedByUserId: userId }],
    ];
    for (const [name, data] of cases) {
      await expect(prisma.approval.create({ data: approval(data) }), name).rejects.toThrow(
        /approvals_decision_check/,
      );
    }
    await expect(
      prisma.approval.create({
        data: approval({ status: 'approved', decidedByUserId: userId, decidedAt: at, jobId: 'j' }),
      }),
    ).resolves.toBeDefined();
    await expect(
      prisma.approval.create({ data: approval({ status: 'expired', decidedAt: at }) }),
    ).resolves.toBeDefined();
  });

  it('refuses a rejection without a note', async () => {
    const rejected = { status: 'rejected', decidedByUserId: userId, decidedAt: new Date() };
    await expect(prisma.approval.create({ data: approval(rejected) })).rejects.toThrow(
      /approvals_reject_note_check/,
    );
    await expect(
      prisma.approval.create({ data: approval({ ...rejected, decisionNote: ' ' }) }),
    ).rejects.toThrow(/approvals_reject_note_check/);
  });

  it('requires an object payload and an array of details', async () => {
    await expect(prisma.approval.create({ data: approval({ payload: [1] }) })).rejects.toThrow(
      /approvals_payload_object_check/,
    );
    await expect(prisma.approval.create({ data: approval({ details: {} }) })).rejects.toThrow(
      /approvals_details_array_check/,
    );
  });
});

describe('notifications', () => {
  it('accepts an in-app link and refuses anything else', async () => {
    await expect(
      prisma.notification.create({
        data: notification({ link: `/b/${BUSINESS_A.id}/approvals` }),
      }),
    ).resolves.toBeDefined();
    for (const link of ['https://evil.example', '//evil.example/x', 'approvals', 'javascript:x']) {
      await expect(
        prisma.notification.create({ data: notification({ link }) }),
        link,
      ).rejects.toThrow(/notifications_link_check/);
    }
  });

  it('needs entity type and ID together', async () => {
    await expect(
      prisma.notification.create({ data: notification({ entityType: 'approval' }) }),
    ).rejects.toThrow(/notifications_entity_check/);
    await expect(
      prisma.notification.create({ data: notification({ entityId: randomUUID() }) }),
    ).rejects.toThrow(/notifications_entity_check/);
  });

  it('refuses a recipient from another business (composite foreign key)', async () => {
    await expect(
      prisma.notification.create({ data: notification({ membershipId: membershipB }) }),
    ).rejects.toThrow(/foreign key|notifications_business_id_membership_id_fkey/i);
  });

  it('keeps one notification per member and dedupe key', async () => {
    const dedupeKey = `dedupe-${run}`;
    const first = await prisma.notification.createMany({
      data: [notification({ dedupeKey }), notification({ dedupeKey })],
      skipDuplicates: true,
    });
    expect(first.count).toBe(1);
  });
});

describe('business idempotency store', () => {
  const t0 = new Date('2026-12-17T10:00:00.000Z');
  const later = (ms: number) => new Date(t0.getTime() + ms);
  const storeFor = (businessId: string, user = userId) =>
    businessIdempotencyStore(forBusiness(prisma, businessId), businessId, user);

  it('claims, replays the same request and refuses a different one', async () => {
    const store = storeFor(BUSINESS_A.id);
    const key = `k1-${run}`;
    const claim = await store.claim(key, FP1, t0);
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') return;

    // Still running: a second request waits.
    expect(await store.claim(key, FP1, later(1000))).toEqual({ kind: 'in_progress' });

    await store.complete(claim.id, 201, { id: 'x' });
    expect(await store.claim(key, FP1, later(2000))).toEqual({
      kind: 'replay',
      status: 201,
      body: { id: 'x' },
    });
    expect(await store.claim(key, FP2, later(2000))).toEqual({ kind: 'mismatch' });
  });

  it('replays a response without a body (204) as null', async () => {
    const store = storeFor(BUSINESS_A.id);
    const key = `k-empty-${run}`;
    const claim = await store.claim(key, FP1, t0);
    if (claim.kind !== 'claimed') throw new Error('not claimed');
    await store.complete(claim.id, 204, null);
    expect(await store.claim(key, FP1, later(1))).toEqual({
      kind: 'replay',
      status: 204,
      body: null,
    });
  });

  it('frees the key after a failed request, so a retry runs again', async () => {
    const store = storeFor(BUSINESS_A.id);
    const key = `k-release-${run}`;
    const claim = await store.claim(key, FP1, t0);
    if (claim.kind !== 'claimed') throw new Error('not claimed');
    await store.release(claim.id);
    expect((await store.claim(key, FP2, later(1))).kind).toBe('claimed');
  });

  it('lets a retry take over a key whose request crashed (lock ran out)', async () => {
    const store = storeFor(BUSINESS_A.id);
    const key = `k-lock-${run}`;
    const first = await store.claim(key, FP1, t0);
    if (first.kind !== 'claimed') throw new Error('not claimed');
    expect(await store.claim(key, FP1, later(IDEMPOTENCY_LOCK_MS - 1))).toEqual({
      kind: 'in_progress',
    });
    const takeover = await store.claim(key, FP1, later(IDEMPOTENCY_LOCK_MS + 1));
    expect(takeover).toEqual({ kind: 'claimed', id: first.id });
    // Only one of two simultaneous takeovers wins.
    const both = await Promise.all([
      store.claim(key, FP1, later(2 * IDEMPOTENCY_LOCK_MS + 10)),
      store.claim(key, FP1, later(2 * IDEMPOTENCY_LOCK_MS + 10)),
    ]);
    expect(both.map((c) => c.kind).sort()).toEqual(['claimed', 'in_progress']);
  });

  it('forgets a stored response after 24 hours', async () => {
    const store = storeFor(BUSINESS_A.id);
    const key = `k-ttl-${run}`;
    const claim = await store.claim(key, FP1, t0);
    if (claim.kind !== 'claimed') throw new Error('not claimed');
    await store.complete(claim.id, 200, { ok: true });
    expect((await store.claim(key, FP2, later(IDEMPOTENCY_TTL_MS - 1))).kind).toBe('mismatch');
    expect(await store.claim(key, FP2, later(IDEMPOTENCY_TTL_MS + 1))).toEqual({
      kind: 'claimed',
      id: claim.id,
    });
  });

  it('keeps keys per business and per user', async () => {
    const key = `k-scope-${run}`;
    const a = await storeFor(BUSINESS_A.id).claim(key, FP1, t0);
    if (a.kind !== 'claimed') throw new Error('not claimed');
    await storeFor(BUSINESS_A.id).complete(a.id, 201, { from: 'a' });
    // Same key, other business or other user: a fresh claim, never A's response.
    expect((await storeFor(BUSINESS_B.id).claim(key, FP1, t0)).kind).toBe('claimed');
    expect((await storeFor(BUSINESS_A.id, otherUserId).claim(key, FP1, t0)).kind).toBe('claimed');
    // Another user cannot complete or release this user's key.
    await storeFor(BUSINESS_A.id, otherUserId).release(a.id);
    await storeFor(BUSINESS_A.id, otherUserId).complete(a.id, 200, { from: 'other' });
    expect(await storeFor(BUSINESS_A.id).claim(key, FP1, t0)).toEqual({
      kind: 'replay',
      status: 201,
      body: { from: 'a' },
    });
  });
});

describe('user idempotency store', () => {
  const t0 = new Date('2026-12-17T10:00:00.000Z');
  const users = createUserIdempotencyStore(prisma);

  it('claims, replays, refuses a different request and keeps keys per user', async () => {
    const key = `u-${run}`;
    const store = users.forUser(userId);
    const claim = await store.claim(key, FP1, t0);
    if (claim.kind !== 'claimed') throw new Error('not claimed');
    expect(await store.claim(key, FP1, t0)).toEqual({ kind: 'in_progress' });
    await store.complete(claim.id, 201, { id: 'biz' });
    expect(await store.claim(key, FP1, t0)).toEqual({
      kind: 'replay',
      status: 201,
      body: { id: 'biz' },
    });
    expect(await store.claim(key, FP2, t0)).toEqual({ kind: 'mismatch' });
    expect((await users.forUser(otherUserId).claim(key, FP1, t0)).kind).toBe('claimed');
  });

  it('frees the key after a failed request and expires after 24 hours', async () => {
    const store = users.forUser(userId);
    const key = `u-release-${run}`;
    const claim = await store.claim(key, FP1, t0);
    if (claim.kind !== 'claimed') throw new Error('not claimed');
    await store.release(claim.id);
    const again = await store.claim(key, FP1, t0);
    if (again.kind !== 'claimed') throw new Error('not claimed again');
    await store.complete(again.id, 200, {});
    const after = new Date(t0.getTime() + IDEMPOTENCY_TTL_MS + 1);
    expect((await store.claim(key, FP2, after)).kind).toBe('claimed');
  });
});
