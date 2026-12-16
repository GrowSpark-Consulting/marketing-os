/**
 * Tenant isolation for the secrets table (Week 1 plan day 4, like day 2's suite; CLAUDE.md rules 2
 * and 4; D13). Acting as Business A, every vault store operation and every tenant-client route to
 * the table must find nothing of Business B and change nothing of it, byte for byte.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrismaClient, type PrismaClient } from './client.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from './seed-businesses.js';
import { forBusiness } from './tenant.js';
import { createVaultStore, type SealedColumns, type SecretRecord } from './vault-store.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '')
    throw new Error(`${name} is not set (see .env.example).`);
  return value;
}

const prisma: PrismaClient = createPrismaClient({ connectionString: requireEnv('DATABASE_URL') });
const store = createVaultStore(prisma);
const run = randomUUID().slice(0, 8);
const prefix = `t-${run}-`;

const sealed = (): SealedColumns => ({
  ciphertext: randomBytes(48),
  iv: randomBytes(12),
  authTag: randomBytes(16),
  wrappedKey: randomBytes(60),
  keyVersion: 'v1',
});

let bSecret: SecretRecord;

/** Every column of Business B's test rows, encrypted bytes included (hex). */
async function snapshotB(): Promise<string> {
  const rows = await prisma.secret.findMany({
    where: { businessId: BUSINESS_B.id, externalRef: { startsWith: prefix } },
    omit: { ciphertext: false, iv: false, authTag: false, wrappedKey: false },
    orderBy: { id: 'asc' },
  });
  return JSON.stringify(rows, (_key, value: unknown) =>
    value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value,
  );
}

beforeAll(async () => {
  await seedTestBusinesses(prisma);
});

beforeEach(async () => {
  await prisma.secret.deleteMany({ where: { externalRef: { startsWith: prefix } } });
  bSecret = await store.create(BUSINESS_B.id, {
    id: randomUUID(),
    kind: 'meta',
    provider: 'meta',
    externalRef: `${prefix}shared`,
    lastFour: 'b4b4',
    expiresAt: null,
    sealed: sealed(),
  });
});

afterAll(async () => {
  await prisma.secret.deleteMany({ where: { externalRef: { startsWith: prefix } } });
  await prisma.$disconnect();
});

describe("acting as Business A on Business B's secret", () => {
  const attempts: [string, () => Promise<unknown>, unknown][] = [
    ['find', () => store.find(BUSINESS_A.id, bSecret.id), null],
    ['findByRef', () => store.findByRef(BUSINESS_A.id, 'meta', bSecret.externalRef), null],
    ['readSealed', () => store.readSealed(BUSINESS_A.id, bSecret.id), null],
    [
      'replaceValue',
      () =>
        store.replaceValue(BUSINESS_A.id, bSecret.id, {
          provider: 'meta',
          lastFour: null,
          expiresAt: null,
          sealed: sealed(),
        }),
      null,
    ],
    [
      'setStatus',
      () => store.setStatus(BUSINESS_A.id, bSecret.id, { status: 'needs_reconnect' }),
      null,
    ],
    ['revoke', () => store.revoke(BUSINESS_A.id, bSecret.id, new Date()), null],
    [
      'replaceWrappedKey (claiming Business A)',
      async () => {
        const current = await store.readSealed(BUSINESS_B.id, bSecret.id);
        if (!current?.sealed) throw new Error('missing');
        return store.replaceWrappedKey(
          { id: bSecret.id, businessId: BUSINESS_A.id },
          current.sealed,
          { wrappedKey: randomBytes(60), keyVersion: 'v2' },
        );
      },
      false,
    ],
  ];

  it.each(attempts)('%s finds or changes nothing', async (_name, attempt, expected) => {
    const before = await snapshotB();
    expect(await attempt()).toEqual(expected);
    expect(await snapshotB()).toBe(before);
  });

  it('list never shows it, whatever the filter or cursor', async () => {
    const before = await snapshotB();
    for (const filter of [
      { limit: 100 },
      { limit: 100, kind: 'meta' as const },
      { limit: 100, status: 'active' as const },
      { limit: 100, cursor: '00000000-0000-7000-8000-000000000000' },
    ]) {
      const rows = await store.list(BUSINESS_A.id, filter);
      expect(rows.some((row) => row.businessId !== BUSINESS_A.id)).toBe(false);
      expect(rows.some((row) => row.id === bSecret.id)).toBe(false);
    }
    expect(await snapshotB()).toBe(before);
  });

  it('creating the same kind and reference in A makes a separate row; B is untouched', async () => {
    const before = await snapshotB();
    const a = await store.create(BUSINESS_A.id, {
      id: randomUUID(),
      kind: 'meta',
      provider: 'meta',
      externalRef: bSecret.externalRef,
      lastFour: null,
      expiresAt: null,
      sealed: sealed(),
    });
    expect(a.businessId).toBe(BUSINESS_A.id);
    expect(a.id).not.toBe(bSecret.id);
    expect(await snapshotB()).toBe(before);
  });

  it("creating a row in A with B's secret ID fails (primary key), B is untouched", async () => {
    const before = await snapshotB();
    await expect(
      store.create(BUSINESS_A.id, {
        id: bSecret.id,
        kind: 'google',
        provider: 'google',
        externalRef: `${prefix}steal-id`,
        lastFour: null,
        expiresAt: null,
        sealed: sealed(),
      }),
    ).rejects.toThrow();
    expect(await snapshotB()).toBe(before);
  });

  it('the tenant client of A (ctx.db) cannot reach the table at all', async () => {
    const asA = forBusiness(prisma, BUSINESS_A.id) as unknown as {
      secret: Record<string, (args?: object) => Promise<unknown>>;
    };
    const before = await snapshotB();
    for (const operation of ['findMany', 'findFirst', 'count', 'updateMany', 'deleteMany']) {
      const method = asA.secret[operation];
      if (method === undefined) throw new Error(`no ${operation}`);
      await expect(method({ where: { id: bSecret.id } })).rejects.toThrow(/sealed/);
    }
    expect(await snapshotB()).toBe(before);
  });
});

describe('secrets table in the catalog', () => {
  it('has business_id first in every index and a composite unique (business_id, id) for D12', async () => {
    const indexes = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'secrets'`;
    const defs = indexes.map((i) => i.indexdef).filter((d) => !d.includes('secrets_pkey'));
    expect(defs.length).toBeGreaterThanOrEqual(2);
    for (const def of defs) expect(def).toMatch(/\(business_id[,)]/);
    expect(defs.some((d) => /UNIQUE INDEX .* \(business_id, id\)/.test(d))).toBe(true);
  });
});
