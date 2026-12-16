import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openSecret, sealSecret, type SealedSecret, type WrappedDataKey } from './envelope.js';
import { rotateMasterKey, type RewrapCandidate, type RewrapStore } from './rotation.js';
import { testKeyring } from './test-support.js';

interface Row extends SealedSecret {
  id: string;
  businessId: string;
  kind: string;
  revoked: boolean;
}

/** In-memory stand-in for the secrets table (the database version is tested in Group B). */
class MemoryStore implements RewrapStore {
  rows: Row[] = [];
  /** Called before each conditional update, to simulate a concurrent change. */
  beforeReplace: ((row: Row) => void) | undefined;

  listForRewrap({
    activeVersion,
    afterId,
    limit,
  }: {
    activeVersion: string;
    afterId: string | undefined;
    limit: number;
  }) {
    return Promise.resolve(
      this.rows
        .filter(
          (r) =>
            !r.revoked &&
            r.keyVersion !== activeVersion &&
            (afterId === undefined || r.id > afterId),
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit)
        .map((r): RewrapCandidate => ({
          id: r.id,
          businessId: r.businessId,
          kind: r.kind,
          wrappedKey: r.wrappedKey,
          keyVersion: r.keyVersion,
        })),
    );
  }

  replaceWrappedKey(
    row: { id: string; businessId: string },
    from: WrappedDataKey,
    to: WrappedDataKey,
  ) {
    const target = this.rows.find((r) => r.id === row.id && r.businessId === row.businessId);
    if (target) this.beforeReplace?.(target);
    if (
      !target ||
      target.revoked ||
      target.keyVersion !== from.keyVersion ||
      !Buffer.from(target.wrappedKey).equals(Buffer.from(from.wrappedKey))
    ) {
      return Promise.resolve(false);
    }
    target.wrappedKey = to.wrappedKey;
    target.keyVersion = to.keyVersion;
    return Promise.resolve(true);
  }

  countByKeyVersion() {
    const counts: Record<string, number> = {};
    for (const r of this.rows)
      if (!r.revoked) counts[r.keyVersion] = (counts[r.keyVersion] ?? 0) + 1;
    return Promise.resolve(counts);
  }
}

const k1 = randomBytes(32).toString('base64');
const k2 = randomBytes(32).toString('base64');
const v1Ring = testKeyring({ v1: k1 }, 'v1');
const rotating = testKeyring({ v1: k1, v2: k2 }, 'v2');
const v2Only = testKeyring({ v2: k2 }, 'v2');

function seed(store: MemoryStore, count: number, ring = v1Ring) {
  const values = new Map<string, string>();
  for (let i = 0; i < count; i += 1) {
    const binding = {
      businessId: randomUUID(),
      secretId: randomUUID(),
      kind: i % 2 ? 'meta' : 'google',
    };
    const value = `token-${i}-${randomUUID()}`;
    values.set(binding.secretId, value);
    store.rows.push({
      id: binding.secretId,
      businessId: binding.businessId,
      kind: binding.kind,
      revoked: false,
      ...sealSecret(ring, binding, value),
    });
  }
  return values;
}

describe('rotateMasterKey', () => {
  it('re-wraps every data key in batches; ciphertexts are untouched; old version can then go', async () => {
    const store = new MemoryStore();
    const values = seed(store, 7);
    const ciphertexts = store.rows.map((r) => Buffer.from(r.ciphertext).toString('hex'));

    const report = await rotateMasterKey(rotating, store, { batchSize: 3 });
    expect(report).toEqual({
      activeVersion: 'v2',
      rewrapped: 7,
      skipped: 0,
      failed: [],
      remaining: 0,
      byVersion: { v2: 7 },
    });
    expect(store.rows.map((r) => Buffer.from(r.ciphertext).toString('hex'))).toEqual(ciphertexts);
    for (const r of store.rows) {
      expect(
        openSecret(v2Only, { businessId: r.businessId, secretId: r.id, kind: r.kind }, r),
      ).toBe(values.get(r.id));
    }
    // A second run has nothing to do.
    expect((await rotateMasterKey(rotating, store)).rewrapped).toBe(0);
  });

  it('skips a row that changed during rotation and reports rows it cannot unwrap, without values', async () => {
    const store = new MemoryStore();
    seed(store, 3);
    const [changed, broken] = store.rows as [Row, Row, Row];
    broken.keyVersion = 'v9';
    store.beforeReplace = (row) => {
      if (row.id === changed.id) row.wrappedKey = randomBytes(60);
    };
    const report = await rotateMasterKey(rotating, store);
    expect(report.rewrapped).toBe(1);
    expect(report.skipped).toBe(1);
    expect(report.failed).toEqual([
      { id: broken.id, businessId: broken.businessId, reason: 'unknown_key_version' },
    ]);
    expect(report.remaining).toBe(2);
  });

  it('ignores revoked rows', async () => {
    const store = new MemoryStore();
    seed(store, 2);
    (store.rows[0] as Row).revoked = true;
    const report = await rotateMasterKey(rotating, store);
    expect(report).toMatchObject({ rewrapped: 1, remaining: 0, byVersion: { v2: 1 } });
  });
});
