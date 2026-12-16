/**
 * Vault master keys (Week 1 plan day 4; CLAUDE.md rules 6 and 9; D13).
 *
 * The master keys live only in the hosting platform's secret environment variables, never in the
 * repository or the database. A different set for local, staging, production and every client
 * instance:
 *
 *   VAULT_MASTER_KEYS=v1:<base64 of 32 random bytes>,v2:<base64 of 32 random bytes>
 *   VAULT_ACTIVE_KEY_VERSION=v2
 *
 * The active version wraps every new data key. Older versions stay listed until `pnpm vault:rotate`
 * has re-wrapped every data key with the active one; only then may an old version be removed.
 *
 * Parsing never puts a key, or any part of the input, into an error message: problems name the
 * variable and the version only. The parsed keys are Node `KeyObject`s, which print and serialise
 * without their material (`JSON.stringify` gives `{}`).
 */
import { createSecretKey, type KeyObject } from 'node:crypto';

export const MASTER_KEY_BYTES = 32;
/** `v` followed by a positive integer without leading zeros: v1, v2, … v999999. */
export const KEY_VERSION_PATTERN = /^v[1-9][0-9]{0,5}$/;
/** Canonical standard base64 of exactly 32 bytes: 43 characters and one `=`. */
const BASE64_32_BYTES = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

export interface VaultKeyring {
  /** The version that wraps new data keys. Always one of `versions`. */
  readonly activeVersion: string;
  /** Every configured version, oldest first (numeric order). */
  readonly versions: readonly string[];
  /** The master key for a version, or undefined if it is not configured. */
  key(version: string): KeyObject | undefined;
}

/** Numeric order of `v<N>` versions. */
export function compareKeyVersions(a: string, b: string): number {
  return Number(a.slice(1)) - Number(b.slice(1));
}

class Keyring implements VaultKeyring {
  readonly activeVersion: string;
  readonly versions: readonly string[];
  readonly #keys: ReadonlyMap<string, KeyObject>;

  constructor(keys: Map<string, KeyObject>, activeVersion: string) {
    this.#keys = keys;
    this.activeVersion = activeVersion;
    this.versions = Object.freeze([...keys.keys()].sort(compareKeyVersions));
    Object.freeze(this);
  }

  key(version: string): KeyObject | undefined {
    return this.#keys.get(version);
  }

  /** Logging a config never prints key material, only which versions exist. */
  toJSON(): { activeVersion: string; versions: readonly string[] } {
    return { activeVersion: this.activeVersion, versions: this.versions };
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `VaultKeyring { activeVersion: '${this.activeVersion}', versions: [${this.versions.map((v) => `'${v}'`).join(', ')}] }`;
  }
}

export type VaultKeyParseResult =
  | { ok: true; keyring: VaultKeyring }
  | { ok: false; problems: { variable: string; message: string }[] };

/**
 * Parses and validates the two variables. Every problem is reported (never a value), so the
 * config error lists them all at once.
 */
export function parseVaultKeys(
  masterKeys: string | undefined,
  activeVersion: string | undefined,
): VaultKeyParseResult {
  const problems: { variable: string; message: string }[] = [];
  const keysProblem = (message: string) =>
    problems.push({ variable: 'VAULT_MASTER_KEYS', message });

  const keys = new Map<string, KeyObject>();
  const raw = masterKeys?.trim() ?? '';
  if (raw === '') {
    keysProblem(
      'Required: one or more comma-separated "<version>:<base64 32-byte key>" entries (run pnpm vault:keygen locally)',
    );
  } else {
    const seenMaterial: Buffer[] = [];
    raw.split(',').forEach((entry, index) => {
      const position = `entry ${index + 1}`;
      const separator = entry.indexOf(':');
      if (separator === -1) {
        keysProblem(`${position} must look like "<version>:<base64 key>"`);
        return;
      }
      const version = entry.slice(0, separator).trim();
      const encoded = entry.slice(separator + 1).trim();
      if (!KEY_VERSION_PATTERN.test(version)) {
        keysProblem(`${position} has an invalid version (expected v1, v2, …)`);
        return;
      }
      if (keys.has(version)) {
        keysProblem(`version ${version} is listed more than once`);
        return;
      }
      // Strict: canonical base64 that decodes to exactly 32 bytes. Buffer.from(…, 'base64') alone
      // silently skips invalid characters, so the pattern is checked first.
      const material = BASE64_32_BYTES.test(encoded) ? Buffer.from(encoded, 'base64') : undefined;
      if (material?.length !== MASTER_KEY_BYTES || material.toString('base64') !== encoded) {
        keysProblem(
          `version ${version} must be standard base64 of exactly ${MASTER_KEY_BYTES} bytes (44 characters)`,
        );
        return;
      }
      if (material.every((byte) => byte === 0)) {
        keysProblem(`version ${version} is all zeros: generate a random key`);
        return;
      }
      if (seenMaterial.some((other) => other.equals(material))) {
        keysProblem(`version ${version} repeats the key of another version`);
        return;
      }
      seenMaterial.push(material);
      // createSecretKey copies the bytes; the copies here are zeroed once all entries are checked.
      keys.set(version, createSecretKey(material));
    });
    seenMaterial.forEach((material) => material.fill(0));
  }

  const active = activeVersion?.trim() ?? '';
  if (active === '') {
    problems.push({
      variable: 'VAULT_ACTIVE_KEY_VERSION',
      message: 'Required: the version in VAULT_MASTER_KEYS that wraps new data keys (e.g. v1)',
    });
  } else if (!KEY_VERSION_PATTERN.test(active)) {
    problems.push({
      variable: 'VAULT_ACTIVE_KEY_VERSION',
      message: 'must be a version such as v1',
    });
  } else if (problems.length === 0 && !keys.has(active)) {
    problems.push({
      variable: 'VAULT_ACTIVE_KEY_VERSION',
      message: `version ${active} is not listed in VAULT_MASTER_KEYS`,
    });
  }

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, keyring: new Keyring(keys, active) };
}
