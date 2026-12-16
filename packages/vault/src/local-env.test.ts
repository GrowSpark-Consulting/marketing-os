import { parseVaultKeys } from '@marketing-os/core';
import { describe, expect, it } from 'vitest';
import { addMasterKey } from './local-env.js';

const BASE = 'APP_ENV=local\nDATABASE_URL=postgresql://x\n';

function keysIn(text: string): { keys: string; active: string } {
  const keys = /^VAULT_MASTER_KEYS=(.*)$/m.exec(text)?.[1] ?? '';
  const active = /^VAULT_ACTIVE_KEY_VERSION=(.*)$/m.exec(text)?.[1] ?? '';
  return { keys, active };
}

describe('vault:keygen (addMasterKey)', () => {
  it('adds v1 when no key is set, keeps other lines, never prints the key', () => {
    const result = addMasterKey(BASE, { newVersion: false });
    expect(result.ok).toBe(true);
    const text = result.text ?? '';
    expect(text.startsWith(BASE)).toBe(true);
    const { keys, active } = keysIn(text);
    expect(active).toBe('v1');
    expect(parseVaultKeys(keys, active).ok).toBe(true);
    expect(result.message).not.toContain(keys.slice(3));
    expect(result.message).toContain('v1');
  });

  it('fills the empty placeholders from .env.example in place and keeps CRLF line endings', () => {
    const example = 'APP_ENV=local\r\nVAULT_MASTER_KEYS=\r\nVAULT_ACTIVE_KEY_VERSION=\r\nX=1\r\n';
    const text = addMasterKey(example, { newVersion: false }).text ?? '';
    const lines = text.split('\r\n');
    expect(lines[1]).toMatch(/^VAULT_MASTER_KEYS=v1:[A-Za-z0-9+/]{43}=$/);
    expect(lines[2]).toBe('VAULT_ACTIVE_KEY_VERSION=v1');
    expect(lines[3]).toBe('X=1');
    expect(text.endsWith('\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('changes nothing when a valid key is already set', () => {
    const withKey = addMasterKey(BASE, { newVersion: false }).text ?? '';
    const again = addMasterKey(withKey, { newVersion: false });
    expect(again).toMatchObject({ ok: true, text: undefined });
    expect(again.message).toMatch(/already set/);
  });

  it('--new-version adds the next version, makes it active and keeps the old one', () => {
    const withKey = addMasterKey(BASE, { newVersion: false }).text ?? '';
    const v1 = keysIn(withKey).keys;
    const result = addMasterKey(withKey, { newVersion: true });
    const { keys, active } = keysIn(result.text ?? '');
    expect(active).toBe('v2');
    expect(keys.startsWith(`${v1},v2:`)).toBe(true);
    const parsed = parseVaultKeys(keys, active);
    expect(parsed.ok && parsed.keyring.versions).toEqual(['v1', 'v2']);
    expect(result.message).not.toContain(keys.slice(v1.length + 4));
  });

  it('never overwrites a malformed key and does not print it', () => {
    const bad = `${BASE}VAULT_MASTER_KEYS=v1:notbase64secretmaterial\nVAULT_ACTIVE_KEY_VERSION=v1\n`;
    for (const newVersion of [false, true]) {
      const result = addMasterKey(bad, { newVersion });
      expect(result).toMatchObject({ ok: false, text: undefined });
      expect(result.message).not.toContain('notbase64secretmaterial');
    }
  });

  it('refuses a non-local .env and --new-version without a key', () => {
    expect(addMasterKey('APP_ENV=production\n', { newVersion: false })).toMatchObject({
      ok: false,
      text: undefined,
    });
    expect(addMasterKey(BASE, { newVersion: true })).toMatchObject({ ok: false, text: undefined });
  });
});
