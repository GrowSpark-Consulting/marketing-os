/**
 * The vault API against the real PostgreSQL (Week 1 plan day 4; D13): put / get / rotate / revoke /
 * markStatus, who may change secrets (rule 12), another business's secret (404), values copied to
 * another row or business, and master key rotation over the secrets table.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { ActorType, Role } from '@marketing-os/contracts';
import {
  type AppError,
  ConflictError,
  ForbiddenError,
  getContext,
  NotFoundError,
  runWithContext,
  ValidationError,
} from '@marketing-os/core';
import { createDatabase, type Database } from '@marketing-os/db';
import { vaultStoreFor, type RewrapRow, type VaultStore } from '@marketing-os/db/vault-store';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VaultError } from './envelope.js';
import { rotateMasterKey, type RewrapStore } from './rotation.js';
import { testKeyring } from './test-support.js';
import { createVault, type SecretChangeEvent, type SecretInfo, type Vault } from './vault.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '')
    throw new Error(`${name} is not set (see .env.example).`);
  return value;
}

const META_TOKEN =
  'EAAGm0PX4ZCpsBO7ZBq9xZCkLm3vQZA8wZBnYt2ZCHpW5ZAkJr0fZB4sZCdX9ZBcVZAeUZBiOZAmNZBlZD';

const database: Database = createDatabase({ connectionString: requireEnv('DATABASE_URL') });
const store: VaultStore = vaultStoreFor(database);
const k1 = randomBytes(32).toString('base64');
const k2 = randomBytes(32).toString('base64');
const keyringV1 = testKeyring({ v1: k1 }, 'v1');
const events: SecretChangeEvent[] = [];
const vault: Vault = createVault({
  keyring: keyringV1,
  database,
  onChange: (e) => void events.push(e),
});

const run = randomUUID().slice(0, 8);
const ref = (name: string) => `t-${run}-${name}`;
let businessA = '';
let businessB = '';
let ownerId = '';
/** Every secret created here, revoked in afterAll so no test key material stays behind. */
const created: { businessId: string; id: string }[] = [];

interface As {
  actorType?: ActorType;
  role?: Role;
  recentLogin?: boolean;
  businessId?: string;
}

/** Runs `fn` in a request/job context: by default the system actor in Business A. */
function as<T>(options: As, fn: () => Promise<T>): Promise<T> {
  const actorType = options.actorType ?? 'system';
  return runWithContext(
    {
      requestId: `test-${randomUUID()}`,
      actorType,
      database,
      businessId: options.businessId ?? businessA,
      ...(actorType === 'user' ? { userId: ownerId, role: options.role ?? 'owner' } : {}),
    },
    async () => {
      if (options.recentLogin === true) getContext().markRecentLogin();
      return fn();
    },
  );
}

const system = <T>(fn: () => Promise<T>) => as({}, fn);
const owner = <T>(fn: () => Promise<T>) =>
  as({ actorType: 'user', role: 'owner', recentLogin: true }, fn);

async function putMeta(
  name: string,
  value = META_TOKEN,
  businessId = businessA,
): Promise<SecretInfo> {
  const info = await as({ businessId }, () =>
    vault.put({ kind: 'meta', provider: 'meta', externalRef: ref(name), value }),
  );
  created.push({ businessId, id: info.id });
  return info;
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

beforeAll(async () => {
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `vault-${run}`,
    email: `vault-${run}@example.com`,
    name: 'Vault test',
  });
  ownerId = user.id;
  businessA = (
    await database.identity.createBusinessWithOwner(user.id, {
      name: 'Vault A',
      slug: `vault-a-${run}`,
    })
  ).id;
  businessB = (
    await database.identity.createBusinessWithOwner(user.id, {
      name: 'Vault B',
      slug: `vault-b-${run}`,
    })
  ).id;
});

afterAll(async () => {
  for (const { businessId, id } of created) {
    await as({ businessId }, () => vault.revoke(id)).catch(() => undefined);
  }
  await database.close();
});

describe('put and get', () => {
  it('stores a token and decrypts it at the moment of use', async () => {
    const info = await putMeta('roundtrip');
    expect(await system(() => vault.get(info.id))).toBe(META_TOKEN);
    expect(info).toMatchObject({
      kind: 'meta',
      provider: 'meta',
      status: 'active',
      keyVersion: 'v1',
      lastFour: null,
    });
  });

  it('returns metadata only: no value and no key material', async () => {
    const info = await putMeta('shape');
    expect(Object.keys(info).sort()).toEqual(
      [
        'createdAt',
        'expiresAt',
        'externalRef',
        'id',
        'keyVersion',
        'kind',
        'lastCheckedAt',
        'lastFour',
        'provider',
        'revokedAt',
        'status',
        'updatedAt',
      ].sort(),
    );
    expect(JSON.stringify(info)).not.toContain(META_TOKEN);
    expect(JSON.stringify(await system(() => vault.describe(info.id)))).not.toContain(META_TOKEN);
  });

  it('keeps the last 4 characters only when asked, and only for long values', async () => {
    const kept = await system(() =>
      vault.put({
        kind: 'google',
        provider: 'google',
        externalRef: ref('last4'),
        value: META_TOKEN,
        keepLastFour: true,
      }),
    );
    created.push({ businessId: businessA, id: kept.id });
    expect(kept.lastFour).toBe(META_TOKEN.slice(-4));
    const short = await system(() =>
      vault.put({
        kind: 'google',
        provider: 'google',
        externalRef: ref('last4-short'),
        value: 'short-value',
        keepLastFour: true,
      }),
    );
    created.push({ businessId: businessA, id: short.id });
    expect(short.lastFour).toBeNull();
  });

  it('stores the ciphertext, never the value', async () => {
    const info = await putMeta('at-rest');
    const read = await store.readSealed(businessA, info.id);
    const bytes = Buffer.concat(
      Object.values(read?.sealed ?? {}).filter((v) => v instanceof Uint8Array),
    );
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.includes(Buffer.from(META_TOKEN))).toBe(false);
  });

  it('storing the same kind and reference again replaces the value with a new data key, same ID', async () => {
    const first = await putMeta('replace');
    const before = await store.readSealed(businessA, first.id);
    const second = await putMeta('replace', 'EAAnewTokenValue1234567890');
    expect(second.id).toBe(first.id);
    const after = await store.readSealed(businessA, first.id);
    expect(
      Buffer.from(after?.sealed?.wrappedKey ?? []).equals(
        Buffer.from(before?.sealed?.wrappedKey ?? []),
      ),
    ).toBe(false);
    expect(await system(() => vault.get(first.id))).toBe('EAAnewTokenValue1234567890');
  });

  it('concurrent puts of the same new reference end with one secret', async () => {
    const results = await Promise.all(
      ['EAAone111111111111', 'EAAtwo222222222222', 'EAAthree3333333333'].map((value) =>
        system(() =>
          vault.put({ kind: 'linkedin', provider: 'linkedin', externalRef: ref('race'), value }),
        ),
      ),
    );
    const ids = new Set(results.map((r) => r.id));
    expect(ids.size).toBe(1);
    const [id] = ids;
    created.push({ businessId: businessA, id: id ?? '' });
    expect(['EAAone111111111111', 'EAAtwo222222222222', 'EAAthree3333333333']).toContain(
      await system(() => vault.get(id ?? '')),
    );
  });

  it('validates input (rule 10) without echoing the value', async () => {
    const bad = [
      { kind: 'facebook', provider: 'meta', externalRef: ref('bad'), value: META_TOKEN },
      { kind: 'meta', provider: 'Meta', externalRef: ref('bad'), value: META_TOKEN },
      { kind: 'meta', provider: 'meta', externalRef: '', value: META_TOKEN },
      { kind: 'meta', provider: 'meta', externalRef: 'a\nb', value: META_TOKEN },
      { kind: 'meta', provider: 'meta', externalRef: ref('bad'), value: '' },
      { kind: 'meta', provider: 'meta', externalRef: ref('bad'), value: META_TOKEN, extra: true },
    ];
    for (const input of bad) {
      const error = await errorOf(system(() => vault.put(input as Parameters<Vault['put']>[0])));
      expect(error).toBeInstanceOf(ValidationError);
      expect(
        JSON.stringify((error as AppError).details ?? {}) + (error as Error).message,
      ).not.toContain(META_TOKEN);
    }
  });
});

describe('rotate, markStatus and revoke', () => {
  it('rotate replaces the value of an existing secret', async () => {
    const info = await putMeta('rotate-value');
    const expiresAt = new Date('2027-03-01T00:00:00Z');
    const rotated = await system(() =>
      vault.rotate(info.id, { value: 'EAArefreshed99999999', expiresAt }),
    );
    expect(rotated).toMatchObject({ id: info.id, status: 'active', expiresAt });
    expect(await system(() => vault.get(info.id))).toBe('EAArefreshed99999999');
  });

  it('markStatus records health checks; revoked secrets cannot change status', async () => {
    const info = await putMeta('status');
    const checkedAt = new Date('2026-12-16T12:00:00Z');
    expect(
      await system(() => vault.markStatus(info.id, { status: 'needs_reconnect', checkedAt })),
    ).toMatchObject({
      status: 'needs_reconnect',
      lastCheckedAt: checkedAt,
    });
    // A needs_reconnect token can still be read (e.g. to retry once).
    expect(await system(() => vault.get(info.id))).toBe(META_TOKEN);
    await expect(
      system(() => vault.markStatus(info.id, { status: 'revoked' } as never)),
    ).rejects.toBeInstanceOf(ValidationError);
    await system(() => vault.revoke(info.id));
    await expect(
      system(() => vault.markStatus(info.id, { status: 'active' })),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('revoke erases the key material: the value can never be read again', async () => {
    const info = await putMeta('revoke');
    const revoked = await system(() => vault.revoke(info.id));
    expect(revoked).toMatchObject({ status: 'revoked', keyVersion: null });
    const error = await errorOf(system(() => vault.get(info.id)));
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as AppError).details).toEqual({ reason: 'secret_revoked' });
    expect((await store.readSealed(businessA, info.id))?.sealed).toBeNull();
    // Idempotent.
    expect((await system(() => vault.revoke(info.id))).revokedAt).toEqual(revoked.revokedAt);
  });

  it('reports every change without the value, for the activity log and Owner alerts', async () => {
    events.length = 0;
    const info = await putMeta('events');
    await putMeta('events', 'EAAsecond000000000');
    await system(() => vault.markStatus(info.id, { status: 'expiring' }));
    await system(() => vault.revoke(info.id));
    await system(() => vault.revoke(info.id));
    expect(events.map((e) => e.action)).toEqual([
      'secret.created',
      'secret.replaced',
      'secret.status_changed',
      'secret.revoked',
    ]);
    expect(
      events.every(
        (e) => e.businessId === businessA && e.secretId === info.id && e.actorType === 'system',
      ),
    ).toBe(true);
    expect(JSON.stringify(events)).not.toContain(META_TOKEN);
    expect(JSON.stringify(events)).not.toContain('EAAsecond000000000');
  });

  it('lists with cursor pagination, metadata only', async () => {
    for (const name of ['list-1', 'list-2', 'list-3']) {
      await system(() =>
        vault.put({
          kind: 'whatsapp',
          provider: 'meta',
          externalRef: ref(name),
          value: META_TOKEN,
        }),
      );
    }
    const all: SecretInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page += 1) {
      const result = await system(() =>
        vault.list({ kind: 'whatsapp', limit: 2, ...(cursor ? { cursor } : {}) }),
      );
      all.push(...result.data);
      if (result.nextCursor === null) break;
      cursor = result.nextCursor;
    }
    const mine = all.filter((s) => s.externalRef.startsWith(`t-${run}-list-`));
    created.push(...mine.map((s) => ({ businessId: businessA, id: s.id })));
    expect(mine).toHaveLength(3);
    expect(JSON.stringify(all)).not.toContain(META_TOKEN);
  });
});

describe('who may change secrets (rule 12; V1 plan 9.6)', () => {
  const change = (v: Vault, id: string) => [
    () => v.put({ kind: 'meta', provider: 'meta', externalRef: ref('perm'), value: META_TOKEN }),
    () => v.rotate(id, { value: META_TOKEN }),
    () => v.markStatus(id, { status: 'expiring' }),
    () => v.revoke(id),
  ];

  it('an Owner with a recent sign-in may; the system may', async () => {
    const info = await owner(() =>
      vault.put({
        kind: 'meta_page',
        provider: 'meta',
        externalRef: ref('owner'),
        value: META_TOKEN,
      }),
    );
    created.push({ businessId: businessA, id: info.id });
    await owner(() => vault.rotate(info.id, { value: 'EAAownerRotated0000' }));
    expect(await owner(() => vault.get(info.id))).toBe('EAAownerRotated0000');
  });

  it.each<[string, As, string]>([
    ['an Owner without a recent sign-in', { actorType: 'user', role: 'owner' }, 'reauth_required'],
    [
      'an Admin, even with a recent sign-in',
      { actorType: 'user', role: 'admin', recentLogin: true },
      'role_not_allowed',
    ],
    ['an Editor', { actorType: 'user', role: 'editor', recentLogin: true }, 'role_not_allowed'],
    ['a Viewer', { actorType: 'user', role: 'viewer', recentLogin: true }, 'role_not_allowed'],
    ['the AI', { actorType: 'ai' }, 'role_not_allowed'],
  ])('%s may not put, rotate, markStatus or revoke', async (_who, who, reason) => {
    const info = await putMeta(`perm-target-${reason}-${who.role ?? who.actorType ?? ''}`);
    for (const attempt of change(vault, info.id)) {
      const error = await errorOf(as(who, attempt));
      expect(error).toBeInstanceOf(ForbiddenError);
      expect((error as AppError).details).toMatchObject({ reason });
    }
    // Nothing changed.
    expect(await system(() => vault.get(info.id))).toBe(META_TOKEN);
  });

  it('any member and the AI may read a token for use (requests and jobs call the provider)', async () => {
    const info = await putMeta('read-any');
    expect(await as({ actorType: 'user', role: 'viewer' }, () => vault.get(info.id))).toBe(
      META_TOKEN,
    );
    expect(await as({ actorType: 'ai' }, () => vault.get(info.id))).toBe(META_TOKEN);
  });

  it('refuses to run outside a request or job context', async () => {
    await expect(vault.get(randomUUID())).rejects.toThrow(/context/);
  });
});

describe("another business's secret (rule 4)", () => {
  it('is NOT_FOUND for every operation, and listing never shows it', async () => {
    const info = await putMeta('isolation');
    const inB = <T>(fn: () => Promise<T>) => as({ businessId: businessB }, fn);
    const attempts: (() => Promise<unknown>)[] = [
      () => vault.get(info.id),
      () => vault.describe(info.id),
      () => vault.rotate(info.id, { value: 'EAAstolen000000000' }),
      () => vault.markStatus(info.id, { status: 'needs_reconnect' }),
      () => vault.revoke(info.id),
    ];
    for (const attempt of attempts) {
      const error = await errorOf(inB(attempt));
      expect(error).toBeInstanceOf(NotFoundError);
      expect((error as AppError).details).toBeUndefined();
    }
    const listed = await inB(() => vault.list({ limit: 100 }));
    expect(listed.data.some((s) => s.id === info.id)).toBe(false);
    // Unchanged in A.
    expect(await system(() => vault.get(info.id))).toBe(META_TOKEN);
  });

  it('a ciphertext copied to another row, business or kind does not decrypt', async () => {
    const source = await putMeta('copy-source');
    const sealed = (await store.readSealed(businessA, source.id))?.sealed;
    if (!sealed) throw new Error('no sealed columns');
    const copies = [
      { businessId: businessA, kind: 'meta' as const, name: 'copy-row' },
      { businessId: businessB, kind: 'meta' as const, name: 'copy-business' },
      { businessId: businessA, kind: 'google' as const, name: 'copy-kind' },
    ];
    for (const copy of copies) {
      const id = randomUUID();
      await store.create(copy.businessId, {
        id,
        kind: copy.kind,
        provider: 'meta',
        externalRef: ref(copy.name),
        lastFour: null,
        expiresAt: null,
        sealed,
      });
      const error = await errorOf(as({ businessId: copy.businessId }, () => vault.get(id)));
      // Erase the corrupt copy right away, so master key rotation never meets it.
      await store.revoke(copy.businessId, id, new Date());
      expect(error).toBeInstanceOf(VaultError);
      expect((error as VaultError).reason).toBe('decrypt_failed');
      expect((error as Error).message).not.toContain(META_TOKEN);
    }
  });
});

// Runs after the tests above (same file, sequential): any undecryptable row would be reported failed.
describe('master key rotation over the secrets table', () => {
  /** Limits the cross-business store to this test's businesses, so other data is not touched. */
  function onlyOurs(inner: VaultStore): RewrapStore {
    const ours = (row: { businessId: string }) =>
      row.businessId === businessA || row.businessId === businessB;
    return {
      async listForRewrap({ activeVersion, afterId }) {
        const rows: RewrapRow[] = [];
        let cursor = afterId;
        for (;;) {
          const page = await inner.listForRewrap({ activeVersion, afterId: cursor, limit: 500 });
          rows.push(...page.filter(ours));
          if (page.length < 500) return rows;
          cursor = page.at(-1)?.id;
        }
      },
      replaceWrappedKey: (row, from, to) => inner.replaceWrappedKey(row, from, to),
      async countByKeyVersion() {
        const counts: Record<string, number> = {};
        for (const businessId of [businessA, businessB]) {
          const list = await inner.list(businessId, { limit: 10_000 });
          for (const s of list)
            if (s.keyVersion) counts[s.keyVersion] = (counts[s.keyVersion] ?? 0) + 1;
        }
        return counts;
      },
    };
  }

  it('re-wraps every data key with v2; v1 still decrypts until then; afterwards v1 can be removed', async () => {
    const a = await putMeta('rotation-a');
    const b = await putMeta('rotation-b', 'EAAbusinessBtoken000', businessB);
    const ciphertextBefore = (await store.readSealed(businessA, a.id))?.sealed?.ciphertext;

    const rotating = testKeyring({ v1: k1, v2: k2 }, 'v2');
    const vaultV2 = createVault({ keyring: rotating, database });
    // During rotation: v1 secrets still decrypt; new secrets use v2.
    expect(await system(() => vaultV2.get(a.id))).toBe(META_TOKEN);
    const fresh = await system(() =>
      vaultV2.put({
        kind: 'meta',
        provider: 'meta',
        externalRef: ref('rotation-new'),
        value: META_TOKEN,
      }),
    );
    created.push({ businessId: businessA, id: fresh.id });
    expect(fresh.keyVersion).toBe('v2');

    const report = await rotateMasterKey(rotating, onlyOurs(store), { batchSize: 2 });
    expect(report.failed).toEqual([]);
    expect(report.remaining).toBe(0);
    expect(report.rewrapped).toBeGreaterThanOrEqual(2);

    const v2Only = createVault({ keyring: testKeyring({ v2: k2 }, 'v2'), database });
    expect(await system(() => v2Only.get(a.id))).toBe(META_TOKEN);
    expect(await as({ businessId: businessB }, () => v2Only.get(b.id))).toBe(
      'EAAbusinessBtoken000',
    );
    expect((await system(() => v2Only.describe(a.id))).keyVersion).toBe('v2');
    const ciphertextAfter = (await store.readSealed(businessA, a.id))?.sealed?.ciphertext;
    expect(Buffer.from(ciphertextAfter ?? []).equals(Buffer.from(ciphertextBefore ?? []))).toBe(
      true,
    );
    // The old keyring no longer opens it.
    await expect(system(() => vault.get(a.id))).rejects.toMatchObject({
      reason: 'unknown_key_version',
    });
  });
});
