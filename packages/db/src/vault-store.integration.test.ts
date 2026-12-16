/**
 * The secrets table and the vault store against the real PostgreSQL (Week 1 plan day 4; D13):
 * Prisma global omit, the database CHECK constraints, the sealed model in the tenant client, and
 * the store's tenant scoping. The vault's encryption is tested in packages/vault.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, type PrismaClient } from './client.js';
import { createDatabase, databaseClientOf } from './database.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from './seed-businesses.js';
import { forBusiness, TenantIsolationError } from './tenant.js';
import {
  createVaultStore,
  SecretConflictError,
  vaultStoreFor,
  type SealedColumns,
} from './vault-store.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '')
    throw new Error(`${name} is not set (see .env.example).`);
  return value;
}

const prisma: PrismaClient = createPrismaClient({ connectionString: requireEnv('DATABASE_URL') });
const store = createVaultStore(prisma);
const run = randomUUID().slice(0, 8);
const ref = (name: string) => `t-${run}-${name}`;

const sealed = (keyVersion = 'v1'): SealedColumns => ({
  ciphertext: randomBytes(40),
  iv: randomBytes(12),
  authTag: randomBytes(16),
  wrappedKey: randomBytes(60),
  keyVersion,
});

const newRow = (name: string, kind: 'meta' | 'google' = 'meta') => ({
  id: randomUUID(),
  kind,
  provider: 'meta',
  externalRef: ref(name),
  lastFour: null,
  expiresAt: null,
  sealed: sealed(),
});

const ENCRYPTED = ['ciphertext', 'iv', 'authTag', 'wrappedKey'] as const;

beforeAll(async () => {
  await seedTestBusinesses(prisma);
});

afterAll(async () => {
  await prisma.secret.deleteMany({ where: { externalRef: { startsWith: `t-${run}-` } } });
  await prisma.$disconnect();
});

describe('Prisma global omit (encrypted columns are never loaded by default)', () => {
  it('omits them on the raw client, through include, and on the extended clients', async () => {
    const created = await store.create(BUSINESS_A.id, newRow('omit'));

    const plain = await prisma.secret.findUniqueOrThrow({ where: { id: created.id } });
    for (const column of ENCRYPTED) expect(plain).not.toHaveProperty(column);
    expect(plain.keyVersion).toBe('v1');

    const business = await prisma.business.findUniqueOrThrow({
      where: { id: BUSINESS_A.id },
      include: { secrets: { where: { id: created.id } } },
    });
    expect(business.secrets).toHaveLength(1);
    for (const column of ENCRYPTED) expect(business.secrets[0]).not.toHaveProperty(column);

    // Only an explicit per-query opt-in loads them.
    const optIn = await prisma.secret.findUniqueOrThrow({
      where: { id: created.id },
      omit: { ciphertext: false, iv: false, authTag: false, wrappedKey: false },
    });
    expect(optIn.ciphertext).toBeInstanceOf(Uint8Array);
    expect(optIn.wrappedKey).toHaveLength(60);
  });

  it('the store returns records without encrypted columns, except readSealed', async () => {
    const created = await store.create(BUSINESS_A.id, newRow('record'));
    for (const column of ENCRYPTED) expect(created).not.toHaveProperty(column);
    const found = await store.find(BUSINESS_A.id, created.id);
    for (const column of ENCRYPTED) expect(found).not.toHaveProperty(column);
    const read = await store.readSealed(BUSINESS_A.id, created.id);
    expect(read?.sealed?.iv).toHaveLength(12);
    for (const column of ENCRYPTED) expect(read?.record).not.toHaveProperty(column);
  });
});

describe('database CHECK constraints', () => {
  const base = () => ({
    id: randomUUID(),
    businessId: BUSINESS_A.id,
    kind: 'meta' as const,
    provider: 'meta',
    externalRef: ref(`check-${randomUUID().slice(0, 6)}`),
  });
  const material = () => ({
    ciphertext: Uint8Array.from(randomBytes(10)),
    iv: Uint8Array.from(randomBytes(12)),
    authTag: Uint8Array.from(randomBytes(16)),
    wrappedKey: Uint8Array.from(randomBytes(60)),
    keyVersion: 'v1',
  });

  it.each([
    ['missing IV', { iv: null }],
    ['missing auth tag', { authTag: null }],
    ['missing wrapped key', { wrappedKey: null }],
    ['missing key version', { keyVersion: null }],
    ['empty ciphertext', { ciphertext: new Uint8Array(0) }],
    ['11-byte IV', { iv: Uint8Array.from(randomBytes(11)) }],
    ['12-byte auth tag', { authTag: Uint8Array.from(randomBytes(12)) }],
    ['59-byte wrapped key', { wrappedKey: Uint8Array.from(randomBytes(59)) }],
    ['bad key version', { keyVersion: 'version1' }],
  ])('refuses an active secret with %s', async (_what, override) => {
    await expect(
      prisma.secret.create({ data: { ...base(), ...material(), ...override } }),
    ).rejects.toThrow();
  });

  it('refuses a revoked secret that still has key material, and bad providers', async () => {
    await expect(
      prisma.secret.create({
        data: { ...base(), ...material(), status: 'revoked', revokedAt: new Date() },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.secret.create({ data: { ...base(), status: 'revoked' } }),
    ).rejects.toThrow();
    await expect(
      prisma.secret.create({ data: { ...base(), ...material(), provider: 'Meta Inc' } }),
    ).rejects.toThrow();
    await expect(
      prisma.secret.create({ data: { ...base(), ...material(), externalRef: '' } }),
    ).rejects.toThrow();
  });

  it('accepts complete material, and a revoked row without any', async () => {
    await expect(
      prisma.secret.create({ data: { ...base(), ...material() } }),
    ).resolves.toBeDefined();
    await expect(
      prisma.secret.create({ data: { ...base(), status: 'revoked', revokedAt: new Date() } }),
    ).resolves.toBeDefined();
  });
});

describe('the tenant client (ctx.db) cannot reach the Secret model', () => {
  const asA = forBusiness(prisma, BUSINESS_A.id);
  // Untyped access: the TenantClient type has no `secret` delegate at all.
  const untyped = asA as unknown as {
    secret: { findMany(args?: object): Promise<unknown>; create(args: object): Promise<unknown> };
  };

  it('has no secret delegate in its type, and refuses it at runtime', async () => {
    // @ts-expect-error -- the delegate is hidden from TenantClient (D13).
    expect(asA.secret).toBeDefined();
    await expect(untyped.secret.findMany()).rejects.toThrow(TenantIsolationError);
    await expect(untyped.secret.findMany({ omit: { ciphertext: false } })).rejects.toThrow(
      /sealed/,
    );
    await expect(
      untyped.secret.create({ data: { businessId: BUSINESS_A.id, ...newRow('via-ctx') } }),
    ).rejects.toThrow(TenantIsolationError);
  });

  it('refuses the relation from Business in include, select, _count, filters and nested writes', async () => {
    const attempts: (() => Promise<unknown>)[] = [
      () => asA.business.findFirst({ include: { secrets: true } }),
      () => asA.business.findFirst({ include: { secrets: { omit: { ciphertext: false } } } }),
      () => asA.business.findFirst({ select: { secrets: { select: { ciphertext: true } } } }),
      () => asA.business.findFirst({ select: { _count: { select: { secrets: true } } } }),
      () => asA.business.findFirst({ where: { secrets: { some: { kind: 'meta' } } } }),
      () =>
        asA.business.update({
          where: { id: BUSINESS_A.id },
          data: { secrets: { deleteMany: {} } },
        }),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toThrow(/sealed/);
  });

  it('other models still work', async () => {
    await expect(asA.business.findFirst({ select: { id: true } })).resolves.toEqual({
      id: BUSINESS_A.id,
    });
  });
});

describe('vault store', () => {
  it('scopes every per-business operation to the business', async () => {
    const a = await store.create(BUSINESS_A.id, newRow('scoped'));
    expect(await store.find(BUSINESS_B.id, a.id)).toBeNull();
    expect(await store.readSealed(BUSINESS_B.id, a.id)).toBeNull();
    expect(await store.findByRef(BUSINESS_B.id, 'meta', a.externalRef)).toBeNull();
    expect(
      await store.replaceValue(BUSINESS_B.id, a.id, {
        provider: 'meta',
        lastFour: null,
        expiresAt: null,
        sealed: sealed(),
      }),
    ).toBeNull();
    expect(await store.setStatus(BUSINESS_B.id, a.id, { status: 'needs_reconnect' })).toBeNull();
    expect(await store.revoke(BUSINESS_B.id, a.id, new Date())).toBeNull();
    expect((await store.list(BUSINESS_B.id, { limit: 100 })).some((r) => r.id === a.id)).toBe(
      false,
    );
    // Still intact in A.
    expect((await store.readSealed(BUSINESS_A.id, a.id))?.sealed).not.toBeNull();
    expect((await store.find(BUSINESS_A.id, a.id))?.status).toBe('active');
  });

  it('treats a malformed ID as not found', async () => {
    expect(await store.find(BUSINESS_A.id, 'not-a-uuid')).toBeNull();
    expect(await store.readSealed(BUSINESS_A.id, "' OR 1=1 --")).toBeNull();
    expect(await store.list(BUSINESS_A.id, { cursor: 'x', limit: 5 })).toEqual([]);
  });

  it('one secret per kind and external reference; the same reference may exist in another business', async () => {
    const row = newRow('unique');
    await store.create(BUSINESS_A.id, row);
    await expect(store.create(BUSINESS_A.id, { ...row, id: randomUUID() })).rejects.toBeInstanceOf(
      SecretConflictError,
    );
    await expect(
      store.create(BUSINESS_A.id, { ...row, id: randomUUID(), kind: 'google' }),
    ).resolves.toBeDefined();
    await expect(store.create(BUSINESS_B.id, { ...row, id: randomUUID() })).resolves.toBeDefined();
  });

  it('revoke erases the key material, is idempotent, and blocks status changes', async () => {
    const created = await store.create(BUSINESS_A.id, { ...newRow('revoke'), lastFour: 'ab12' });
    const at = new Date('2026-12-16T10:00:00Z');
    const revoked = await store.revoke(BUSINESS_A.id, created.id, at);
    expect(revoked).toMatchObject({
      status: 'revoked',
      revokedAt: at,
      keyVersion: null,
      lastFour: null,
    });
    const raw = await prisma.secret.findUniqueOrThrow({
      where: { id: created.id },
      omit: { ciphertext: false, iv: false, authTag: false, wrappedKey: false },
    });
    expect([raw.ciphertext, raw.iv, raw.authTag, raw.wrappedKey]).toEqual([null, null, null, null]);
    expect((await store.readSealed(BUSINESS_A.id, created.id))?.sealed).toBeNull();
    expect((await store.revoke(BUSINESS_A.id, created.id, new Date()))?.revokedAt).toEqual(at);
    expect(await store.setStatus(BUSINESS_A.id, created.id, { status: 'active' })).toBeNull();
    // Storing a new value re-activates it.
    const again = await store.replaceValue(BUSINESS_A.id, created.id, {
      provider: 'meta',
      lastFour: null,
      expiresAt: null,
      sealed: sealed(),
    });
    expect(again).toMatchObject({ status: 'active', revokedAt: null, keyVersion: 'v1' });
  });

  it('setStatus records the check and the expiry', async () => {
    const created = await store.create(BUSINESS_A.id, newRow('status'));
    const checked = new Date('2026-12-16T11:00:00Z');
    const expires = new Date('2027-02-01T00:00:00Z');
    expect(
      await store.setStatus(BUSINESS_A.id, created.id, {
        status: 'expiring',
        lastCheckedAt: checked,
        expiresAt: expires,
      }),
    ).toMatchObject({
      status: 'expiring',
      lastCheckedAt: checked,
      expiresAt: expires,
    });
  });

  it('replaceWrappedKey updates only an unchanged row (rotation)', async () => {
    const row = newRow('rewrap');
    await store.create(BUSINESS_A.id, row);
    const next = { wrappedKey: randomBytes(60), keyVersion: 'v2' };
    const stale = { wrappedKey: randomBytes(60), keyVersion: 'v1' };
    expect(
      await store.replaceWrappedKey({ id: row.id, businessId: BUSINESS_A.id }, stale, next),
    ).toBe(false);
    expect(
      await store.replaceWrappedKey({ id: row.id, businessId: BUSINESS_B.id }, row.sealed, next),
    ).toBe(false);
    expect(
      await store.replaceWrappedKey({ id: row.id, businessId: BUSINESS_A.id }, row.sealed, next),
    ).toBe(true);
    const read = await store.readSealed(BUSINESS_A.id, row.id);
    expect(read?.sealed?.keyVersion).toBe('v2');
    expect(Buffer.from(read?.sealed?.ciphertext ?? []).equals(row.sealed.ciphertext)).toBe(true);

    const candidates = await store.listForRewrap({
      activeVersion: 'v2',
      afterId: undefined,
      limit: 10_000,
    });
    expect(candidates.some((c) => c.id === row.id)).toBe(false);
    for (const candidate of candidates) expect(candidate).not.toHaveProperty('ciphertext');
  });
});

describe('vaultStoreFor', () => {
  it('works only for a database created by createDatabase', async () => {
    const database = createDatabase({ connectionString: requireEnv('DATABASE_URL'), poolMax: 1 });
    try {
      expect(Object.isFrozen(database)).toBe(true);
      const client = databaseClientOf(database);
      // Identity comparison only: Prisma's client proxy is too deep for toContain's diff.
      expect(Object.values(database).some((value) => value === client)).toBe(false);
      const created = await vaultStoreFor(database).create(BUSINESS_A.id, newRow('via-database'));
      expect(created.businessId).toBe(BUSINESS_A.id);
      expect(() => vaultStoreFor({ ...database })).toThrow(/createDatabase/);
    } finally {
      await database.close();
    }
  });
});
