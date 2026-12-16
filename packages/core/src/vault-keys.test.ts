import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parseVaultKeys, type VaultKeyring } from './vault-keys.js';

const key = () => randomBytes(32).toString('base64');

function keyringOf(keys: string, active: string): VaultKeyring {
  const result = parseVaultKeys(keys, active);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.keyring;
}

function problemsOf(keys: string | undefined, active: string | undefined): string[] {
  const result = parseVaultKeys(keys, active);
  if (result.ok) throw new Error('expected problems');
  return result.problems.map((p) => `${p.variable}: ${p.message}`);
}

describe('parseVaultKeys', () => {
  it('parses versions in numeric order and the active version', () => {
    const keyring = keyringOf(`v10:${key()}, v2:${key()},v1:${key()}`, 'v2');
    expect(keyring.versions).toEqual(['v1', 'v2', 'v10']);
    expect(keyring.activeVersion).toBe('v2');
    expect(keyring.key('v10')?.symmetricKeySize).toBe(32);
    expect(keyring.key('v3')).toBeUndefined();
  });

  it('never exposes key material when logged, inspected or serialised', () => {
    const material = key();
    const keyring = keyringOf(`v1:${material}`, 'v1');
    const hex = Buffer.from(material, 'base64').toString('hex');
    for (const text of [
      JSON.stringify(keyring),
      inspect(keyring, { depth: 10, showHidden: true }),
      inspect(keyring),
    ]) {
      expect(text).not.toContain(material);
      expect(text).not.toContain(hex);
    }
    expect(JSON.stringify(keyring)).toBe('{"activeVersion":"v1","versions":["v1"]}');
    expect(JSON.stringify({ k: keyring.key('v1') })).toBe('{"k":{}}');
  });

  it.each([
    ['missing', undefined],
    ['empty', '  '],
  ])('refuses %s keys', (_label, keys) => {
    expect(problemsOf(keys, 'v1')[0]).toMatch(/^VAULT_MASTER_KEYS: Required/);
  });

  it('refuses a missing or unknown active version', () => {
    expect(problemsOf(`v1:${key()}`, undefined)).toEqual([
      expect.stringMatching(/^VAULT_ACTIVE_KEY_VERSION: Required/),
    ]);
    expect(problemsOf(`v1:${key()}`, 'v2')).toEqual([
      'VAULT_ACTIVE_KEY_VERSION: version v2 is not listed in VAULT_MASTER_KEYS',
    ]);
    expect(problemsOf(`v1:${key()}`, 'one')).toEqual([
      'VAULT_ACTIVE_KEY_VERSION: must be a version such as v1',
    ]);
  });

  // 0xfb bytes encode to '+/v7…', so the base64url case below really differs.
  const valid = Buffer.alloc(32, 0xfb).toString('base64');
  it.each([
    ['no separator', valid],
    ['bad version', `version1:${valid}`],
    ['leading zero', `v01:${valid}`],
    ['16 bytes', `v1:${randomBytes(16).toString('base64')}`],
    ['33 bytes', `v1:${randomBytes(33).toString('base64')}`],
    ['base64url', `v1:${valid.replace(/\+/g, '-').replace(/\//g, '_')}`],
    ['no padding', `v1:${valid.slice(0, 43)}`],
    ['hex', `v1:${randomBytes(32).toString('hex')}`],
    ['stray character', `v1:${valid.slice(0, 10)}*${valid.slice(11)}`],
    ['non-canonical last character', `v1:${valid.slice(0, 42)}B=`],
    ['all zeros', `v1:${Buffer.alloc(32).toString('base64')}`],
  ])('refuses a malformed key (%s) without printing it', (_label, keys) => {
    const problems = problemsOf(keys, 'v1');
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((p) => p.startsWith('VAULT_MASTER_KEYS:'))).toBe(true);
    const secretPart = keys.split(':')[1] ?? keys;
    expect(problems.join('\n')).not.toContain(secretPart);
  });

  it('refuses duplicate versions and the same key under two versions', () => {
    const k = key();
    expect(problemsOf(`v1:${k},v1:${key()}`, 'v1')).toEqual([
      'VAULT_MASTER_KEYS: version v1 is listed more than once',
    ]);
    expect(problemsOf(`v1:${k},v2:${k}`, 'v2')).toEqual([
      'VAULT_MASTER_KEYS: version v2 repeats the key of another version',
    ]);
  });
});
