/**
 * The activity log is append-only (Week 1 plan day 6; CLAUDE.md rule 18), enforced twice:
 * - by the database: a trigger refuses UPDATE, DELETE and TRUNCATE for every role, raw SQL included,
 *   and CHECKs refuse an AI entry without a reason or a user entry without a user;
 * - by the tenant client: update / upsert / delete on ActivityLog throw before reaching SQL, also
 *   through a nested write from Business.
 * Deleting a business that has activity is refused (RESTRICT, D11 item 5).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, type PrismaClient } from './client.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from './seed-businesses.js';
import { forBusiness, TenantIsolationError } from './tenant.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set. Start Docker (pnpm infra:up) and create .env.`);
  }
  return value;
}

const prisma: PrismaClient = createPrismaClient({ connectionString: requireEnv('DATABASE_URL') });
const run = randomUUID().slice(0, 8);

function entry(businessId: string, overrides: Record<string, unknown> = {}) {
  return {
    businessId,
    actorType: 'system' as const,
    action: 'test.activity_check',
    requestId: `req-${run}`,
    correlationId: `corr-${run}`,
    metadata: { run },
    ...overrides,
  };
}

let rowA: { id: string };

beforeAll(async () => {
  await seedTestBusinesses(prisma);
  rowA = await prisma.activityLog.create({ data: entry(BUSINESS_A.id), select: { id: true } });
  await prisma.activityLog.create({ data: entry(BUSINESS_B.id) });
});

afterAll(() => prisma.$disconnect());

describe('database trigger', () => {
  it('refuses UPDATE, also through raw SQL', async () => {
    await expect(
      prisma.activityLog.update({ where: { id: rowA.id }, data: { action: 'test.changed' } }),
    ).rejects.toThrow(/append-only/);
    await expect(
      prisma.$executeRaw`UPDATE activity_log SET reason = 'x' WHERE id = ${rowA.id}::uuid`,
    ).rejects.toThrow(/append-only: UPDATE/);
    await expect(
      prisma.activityLog.updateMany({
        where: { metadata: { equals: { run } } },
        data: { reason: 'x' },
      }),
    ).rejects.toThrow(/append-only/);
  });

  it('refuses DELETE and TRUNCATE', async () => {
    await expect(prisma.activityLog.delete({ where: { id: rowA.id } })).rejects.toThrow(
      /append-only/,
    );
    await expect(
      prisma.$executeRaw`DELETE FROM activity_log WHERE id = ${rowA.id}::uuid`,
    ).rejects.toThrow(/append-only: DELETE/);
    await expect(prisma.$executeRawUnsafe('TRUNCATE activity_log')).rejects.toThrow(
      /append-only: TRUNCATE/,
    );
    expect(await prisma.activityLog.count({ where: { id: rowA.id } })).toBe(1);
  });

  it('refuses deleting a business that has activity (RESTRICT)', async () => {
    await expect(prisma.business.delete({ where: { id: BUSINESS_A.id } })).rejects.toThrow();
    expect(await prisma.business.count({ where: { id: BUSINESS_A.id } })).toBe(1);
  });

  it('refuses an AI entry without a reason and a user entry without a user (CHECKs)', async () => {
    await expect(
      prisma.activityLog.create({ data: entry(BUSINESS_A.id, { actorType: 'ai' }) }),
    ).rejects.toThrow(/activity_log_ai_reason_check/);
    await expect(
      prisma.activityLog.create({ data: entry(BUSINESS_A.id, { actorType: 'ai', reason: '  ' }) }),
    ).rejects.toThrow(/activity_log_ai_reason_check/);
    await expect(
      prisma.activityLog.create({ data: entry(BUSINESS_A.id, { actorType: 'user' }) }),
    ).rejects.toThrow(/activity_log_user_actor_check/);
    await expect(
      prisma.activityLog.create({ data: entry(BUSINESS_A.id, { action: 'Not An Action' }) }),
    ).rejects.toThrow(/activity_log_action_check/);
    await expect(
      prisma.activityLog.create({ data: entry(BUSINESS_A.id, { entityType: 'invitation' }) }),
    ).rejects.toThrow(/activity_log_entity_check/);
    const ok = await prisma.activityLog.create({
      data: entry(BUSINESS_A.id, { actorType: 'ai', reason: 'Proposed a broadcast' }),
      select: { reason: true },
    });
    expect(ok.reason).toBe('Proposed a broadcast');
  });
});

describe('tenant client', () => {
  const asA = forBusiness(prisma, BUSINESS_A.id);

  it('creates and reads entries of its own business only', async () => {
    const created = await asA.activityLog.create({ data: entry(BUSINESS_A.id) });
    expect(created.businessId).toBe(BUSINESS_A.id);
    const mine = await asA.activityLog.findMany({ where: { metadata: { equals: { run } } } });
    expect(mine.every((row) => row.businessId === BUSINESS_A.id)).toBe(true);
    expect(mine.length).toBeGreaterThanOrEqual(2);
  });

  it('refuses update, upsert and delete before they reach SQL', async () => {
    const calls: [string, () => Promise<unknown>][] = [
      ['update', () => asA.activityLog.update({ where: { id: rowA.id }, data: { reason: 'x' } })],
      ['updateMany', () => asA.activityLog.updateMany({ data: { reason: 'x' } })],
      [
        'upsert',
        () =>
          asA.activityLog.upsert({
            where: { id: rowA.id },
            create: entry(BUSINESS_A.id),
            update: { reason: 'x' },
          }),
      ],
      ['delete', () => asA.activityLog.delete({ where: { id: rowA.id } })],
      ['deleteMany', () => asA.activityLog.deleteMany()],
      [
        'nested deleteMany',
        () =>
          asA.business.update({
            where: { id: BUSINESS_A.id },
            data: { activityLog: { deleteMany: {} } },
          }),
      ],
      [
        'nested update',
        () =>
          asA.business.update({
            where: { id: BUSINESS_A.id },
            data: { activityLog: { updateMany: { where: {}, data: { reason: 'x' } } } },
          }),
      ],
    ];
    for (const [name, call] of calls) {
      await expect(call(), name).rejects.toThrow(TenantIsolationError);
      await expect(call(), name).rejects.toThrow(/append-only/);
    }
  });
});
