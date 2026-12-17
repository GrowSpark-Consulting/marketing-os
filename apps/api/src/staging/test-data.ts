/**
 * Staging test data (Week 1 plan day 7: "create test users for the frontend developer"): two test
 * businesses with every role, and a pending approval with its notifications, for Dev B's smoke tests.
 * Used by `pnpm staging:seed` and `pnpm staging:cleanup` (apps/api/scripts/).
 *
 * Rules:
 * - Runs only with APP_ENV=local or staging, and on staging only with `--confirm staging`
 *   (assertTestDataTarget). Production refuses.
 * - Users are real Clerk users of our Development instance, found by email; nothing is created in
 *   Clerk. Their users rows are synced exactly as on sign-in.
 * - Every test business's name starts with TEST_PREFIX. Cleanup touches only businesses whose name
 *   starts with it AND that one of the test users belongs to. It soft-deletes (rule 19): history
 *   tables are append-only (activity log) or RESTRICT (D11), so nothing is hard-deleted.
 * - Everything goes through the same stores, tenant client, activity log and gateway as the API.
 */
import { randomUUID } from 'node:crypto';
import type { Role } from '@marketing-os/contracts';
import {
  getContext,
  recordActivity,
  runWithContext,
  type ClerkDirectory,
  type TenantDatabase,
} from '@marketing-os/core';
import type { IdentityStore } from '@marketing-os/db';
import type { Approvals, Gateway } from '@marketing-os/gateway';
import { makeSlug } from '../routes/businesses.js';

export const TEST_PREFIX = '[test]';
export const BUSINESS_A_NAME = `${TEST_PREFIX} Staging A`;
export const BUSINESS_B_NAME = `${TEST_PREFIX} Staging B`;

/** Test users by seat. `ownerB` owns Business B only (the isolation checks). */
export const SEATS = ['owner', 'admin', 'editor', 'viewer', 'ownerB'] as const;
export type Seat = (typeof SEATS)[number];
export type TestUserEmails = Record<Seat, string>;

const ROLE_IN_A: Record<Exclude<Seat, 'ownerB'>, Role> = {
  owner: 'owner',
  admin: 'admin',
  editor: 'editor',
  viewer: 'viewer',
};

export class TestDataRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TestDataRefusedError';
  }
}

/** Refuses any environment but local and staging; staging needs `--confirm staging`. */
export function assertTestDataTarget(appEnv: string, argv: readonly string[]): void {
  if (appEnv === 'local') return;
  if (appEnv !== 'staging') {
    throw new TestDataRefusedError(
      `Refused: APP_ENV is "${appEnv}". Test data is only for local and staging.`,
    );
  }
  const index = argv.indexOf('--confirm');
  if (index === -1 || argv[index + 1] !== 'staging') {
    throw new TestDataRefusedError('Refused: on staging, pass --confirm staging.');
  }
}

/**
 * Reads STAGING_TEST_USERS: "owner=a@x.com,admin=b@x.com,editor=c@x.com,viewer=d@x.com,ownerB=e@x.com".
 * Every seat is required and every email different.
 */
export function parseTestUsers(value: string | undefined): TestUserEmails {
  const entries = new Map<string, string>();
  for (const part of (value ?? '').split(',')) {
    const [seat, email] = part.split('=').map((s) => s.trim());
    if (seat === undefined || seat === '' || email === undefined) continue;
    entries.set(seat, email.toLowerCase());
  }
  const missing = SEATS.filter((seat) => !entries.has(seat));
  if (missing.length > 0) {
    throw new TestDataRefusedError(
      `STAGING_TEST_USERS must name every seat (${SEATS.join(', ')}); missing: ${missing.join(', ')}.`,
    );
  }
  const unknown = [...entries.keys()].filter(
    (seat) => !(SEATS as readonly string[]).includes(seat),
  );
  if (unknown.length > 0) {
    throw new TestDataRefusedError(`STAGING_TEST_USERS has unknown seats: ${unknown.join(', ')}.`);
  }
  const emails = Object.fromEntries(entries) as TestUserEmails;
  if (new Set(Object.values(emails)).size !== SEATS.length) {
    throw new TestDataRefusedError('STAGING_TEST_USERS: every seat needs a different email.');
  }
  return emails;
}

export interface TestDataDependencies {
  database: TenantDatabase;
  identity: Pick<IdentityStore, 'syncUser' | 'listBusinessesForUser' | 'createBusinessWithOwner'>;
  directory: ClerkDirectory;
  gateway: Gateway;
  approvals: Pick<Approvals, 'list'>;
}

/** Clerk users → our users rows (as on sign-in). Throws listing the emails Clerk does not have. */
async function syncTestUsers(
  deps: Pick<TestDataDependencies, 'identity' | 'directory'>,
  emails: TestUserEmails,
): Promise<Record<Seat, string>> {
  const found = await deps.directory.findByEmails(Object.values(emails));
  const byEmail = new Map(found.map((user) => [user.email, user]));
  const missing = SEATS.filter((seat) => !byEmail.has(emails[seat]));
  if (missing.length > 0) {
    throw new TestDataRefusedError(
      `These test users are not in Clerk with a verified email: ${missing
        .map((seat) => `${seat}=${emails[seat]}`)
        .join(', ')}. Create them in the Clerk Dashboard first (docs/staging-runbook.md).`,
    );
  }
  const ids = {} as Record<Seat, string>;
  for (const seat of SEATS) {
    const user = byEmail.get(emails[seat]);
    if (user === undefined) continue;
    ids[seat] = (await deps.identity.syncUser(user)).id;
  }
  return ids;
}

function asSystem<T>(database: TenantDatabase, businessId: string, fn: () => Promise<T>) {
  return runWithContext(
    { requestId: `test-data-${randomUUID()}`, actorType: 'system', database, businessId },
    fn,
  );
}

async function findOrCreateBusiness(
  deps: Pick<TestDataDependencies, 'identity'>,
  ownerId: string,
  name: string,
): Promise<{ id: string; created: boolean }> {
  const existing = (await deps.identity.listBusinessesForUser(ownerId)).find(
    (b) => b.name === name && b.role === 'owner',
  );
  if (existing !== undefined) return { id: existing.businessId, created: false };
  const business = await deps.identity.createBusinessWithOwner(ownerId, {
    name,
    slug: makeSlug(name),
  });
  return { id: business.id, created: true };
}

/** Adds (or re-activates with this role) a membership, as the system, with an activity entry. */
async function ensureMember(
  database: TenantDatabase,
  businessId: string,
  userId: string,
  role: Role,
): Promise<void> {
  await asSystem(database, businessId, async () => {
    const { db } = getContext();
    const existing = await db.membership.findFirst({ where: { userId } });
    if (existing?.status === 'active' && existing.role === role) return;
    const membership =
      existing === null
        ? await db.membership.create({
            data: { businessId: getContext().requireBusinessId(), userId, role },
            select: { id: true },
          })
        : await db.membership.update({
            where: { id: existing.id },
            data: { status: 'active', role, removedAt: null },
            select: { id: true },
          });
    await recordActivity('member.added', { type: 'membership', id: membership.id }, null, {
      userId,
      role,
      source: 'staging_seed',
    });
  });
}

export interface SeedResult {
  businessA: string;
  businessB: string;
  users: Record<Seat, { email: string; userId: string }>;
  pendingApprovalId: string;
}

/** Creates (or completes) the test data. Safe to run again: it reuses what exists. */
export async function seedTestData(
  deps: TestDataDependencies,
  emails: TestUserEmails,
): Promise<SeedResult> {
  const ids = await syncTestUsers(deps, emails);
  const a = await findOrCreateBusiness(deps, ids.owner, BUSINESS_A_NAME);
  const b = await findOrCreateBusiness(deps, ids.ownerB, BUSINESS_B_NAME);
  for (const seat of ['admin', 'editor', 'viewer'] as const) {
    await ensureMember(deps.database, a.id, ids[seat], ROLE_IN_A[seat]);
  }

  // A pending approval in Business A: the Editor's fake broadcast, through the gateway (D16), so the
  // Owner and Admin also get their notifications. Only one is kept pending.
  const pendingApprovalId = await runWithContext(
    {
      requestId: `test-data-${randomUUID()}`,
      actorType: 'user',
      userId: ids.editor,
      database: deps.database,
      businessId: a.id,
      role: 'editor',
    },
    async () => {
      const pending = await deps.approvals.list({ status: 'pending', limit: 1 });
      const first = pending.data[0];
      if (first !== undefined) return first.id;
      const result = await deps.gateway.execute({
        type: 'test.broadcast',
        input: { recipients: 3 },
        reason: null,
      });
      if (result.outcome !== 'pending_approval') {
        throw new Error("Expected the Editor's broadcast to wait for approval.");
      }
      return result.approvalId;
    },
  );

  const users = Object.fromEntries(
    SEATS.map((seat) => [seat, { email: emails[seat], userId: ids[seat] }]),
  ) as Record<Seat, { email: string; userId: string }>;
  return { businessA: a.id, businessB: b.id, users, pendingApprovalId };
}

export interface CleanupResult {
  /** Businesses soft-deleted now (name and ID). */
  deleted: { id: string; name: string }[];
}

/**
 * Soft-deletes every business whose name starts with TEST_PREFIX and that a test user belongs to
 * (seeded, or created by smoke tests signed in as a test user), and cancels its pending invitations.
 * Run `pnpm staging:seed` afterwards for fresh test data.
 */
export async function cleanupTestData(
  deps: Pick<TestDataDependencies, 'database' | 'identity' | 'directory'>,
  emails: TestUserEmails,
  now: Date = new Date(),
): Promise<CleanupResult> {
  const ids = await syncTestUsers(deps, emails);
  const targets = new Map<string, string>();
  for (const userId of Object.values(ids)) {
    for (const business of await deps.identity.listBusinessesForUser(userId)) {
      if (business.name.startsWith(TEST_PREFIX)) targets.set(business.businessId, business.name);
    }
  }
  const deleted: CleanupResult['deleted'] = [];
  for (const [id, name] of targets) {
    await asSystem(deps.database, id, async () => {
      const { db } = getContext();
      await db.invitation.updateMany({
        where: { acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      await db.business.update({
        where: { id },
        data: { deletedAt: now, status: 'suspended' },
      });
      await recordActivity('business.deleted', { type: 'business', id }, null, {
        source: 'staging_cleanup',
      });
    });
    deleted.push({ id, name });
  }
  return { deleted };
}
