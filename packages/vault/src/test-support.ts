/** Test helpers (not part of the build). */
import { randomBytes } from 'node:crypto';
import { parseVaultKeys, type VaultKeyring } from '@marketing-os/core';

/** A keyring with fresh random keys, or the given base64 keys; the last version is active. */
export function testKeyring(
  versions: Record<string, string> = { v1: randomBytes(32).toString('base64') },
  active = Object.keys(versions).at(-1) ?? 'v1',
): VaultKeyring {
  const raw = Object.entries(versions)
    .map(([version, key]) => `${version}:${key}`)
    .join(',');
  const result = parseVaultKeys(raw, active);
  if (!result.ok) throw new Error('bad test keyring');
  return result.keyring;
}
