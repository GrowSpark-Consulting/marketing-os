/**
 * Master key rotation (Week 1 plan day 4; D13): re-wraps every data key that is not yet under the
 * active master key version, without touching the secrets' ciphertext, IV or tag.
 *
 * Steps for an operator:
 *   1. Add a new version to VAULT_MASTER_KEYS and make it VAULT_ACTIVE_KEY_VERSION (locally:
 *      `pnpm vault:keygen --new-version`). Restart: new secrets now use it, old ones still decrypt.
 *   2. Run `pnpm vault:rotate`. It re-wraps in batches; it is safe to stop and run again.
 *   3. When it reports `remaining: 0`, the old version may be removed from VAULT_MASTER_KEYS.
 *
 * Each row is updated only if its wrapped key is still the one that was read, so a secret that is
 * replaced or revoked during rotation is never overwritten with stale key material.
 */
import type { VaultKeyring } from '@marketing-os/core';
import { rewrapDataKey, VaultError, type WrappedDataKey } from './envelope.js';

/** A row that needs re-wrapping. No ciphertext: rotation never reads the secret itself. */
export interface RewrapCandidate {
  id: string;
  businessId: string;
  kind: string;
  wrappedKey: Uint8Array;
  keyVersion: string;
}

export interface RewrapStore {
  /**
   * Up to `limit` non-revoked rows whose key version is not `activeVersion`, ordered by ID, with ID
   * greater than `afterId`.
   */
  listForRewrap(options: {
    activeVersion: string;
    afterId: string | undefined;
    limit: number;
  }): Promise<RewrapCandidate[]>;
  /** Writes the new wrapped key only if the row still has `from`; returns false otherwise. */
  replaceWrappedKey(
    row: Pick<RewrapCandidate, 'id' | 'businessId'>,
    from: WrappedDataKey,
    to: WrappedDataKey,
  ): Promise<boolean>;
  /** Non-revoked rows per key version (for the report). */
  countByKeyVersion(): Promise<Record<string, number>>;
}

export interface RotationReport {
  activeVersion: string;
  rewrapped: number;
  /** Changed by someone else while rotating (replaced or revoked); already on the active key or gone. */
  skipped: number;
  /** Rows that could not be re-wrapped: IDs and reasons only, never values. */
  failed: { id: string; businessId: string; reason: string }[];
  /** Non-revoked rows still under an older version after this run. */
  remaining: number;
  /** Non-revoked rows per key version after this run. */
  byVersion: Record<string, number>;
}

export async function rotateMasterKey(
  keyring: VaultKeyring,
  store: RewrapStore,
  options: { batchSize?: number } = {},
): Promise<RotationReport> {
  const limit = options.batchSize ?? 200;
  const activeVersion = keyring.activeVersion;
  const report: RotationReport = {
    activeVersion,
    rewrapped: 0,
    skipped: 0,
    failed: [],
    remaining: 0,
    byVersion: {},
  };

  let afterId: string | undefined;
  for (;;) {
    const batch = await store.listForRewrap({ activeVersion, afterId, limit });
    for (const row of batch) {
      const from = { wrappedKey: row.wrappedKey, keyVersion: row.keyVersion };
      let to: WrappedDataKey;
      try {
        to = rewrapDataKey(
          keyring,
          { businessId: row.businessId, secretId: row.id, kind: row.kind },
          from,
        );
      } catch (error) {
        if (!(error instanceof VaultError)) throw error;
        report.failed.push({ id: row.id, businessId: row.businessId, reason: error.reason });
        continue;
      }
      if (await store.replaceWrappedKey(row, from, to)) report.rewrapped += 1;
      else report.skipped += 1;
    }
    if (batch.length < limit) break;
    afterId = batch.at(-1)?.id;
  }

  report.byVersion = await store.countByKeyVersion();
  report.remaining = Object.entries(report.byVersion)
    .filter(([version]) => version !== activeVersion)
    .reduce((sum, [, count]) => sum + count, 0);
  return report;
}
