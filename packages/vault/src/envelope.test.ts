import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AUTH_TAG_BYTES,
  IV_BYTES,
  MAX_SECRET_BYTES,
  openSecret,
  rewrapDataKey,
  sealSecret,
  VaultError,
  WRAPPED_KEY_BYTES,
  type SealedSecret,
  type SecretBinding,
} from './envelope.js';
import { testKeyring } from './test-support.js';

const TOKEN = 'EAAGm0PX4ZCpsBAOZCZBxkQ7test1meta2token3value4ZDZD';

const binding = (): SecretBinding => ({
  businessId: randomUUID(),
  secretId: randomUUID(),
  kind: 'meta',
});

function reasonOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof VaultError) return error.reason;
    throw error;
  }
  throw new Error('expected a VaultError');
}

/** Flips one bit of one byte, returning a copy. */
function flip(bytes: Uint8Array, index = 0): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy[index] = (copy[index] ?? 0) ^ 0x01;
  return copy;
}

describe('sealSecret / openSecret', () => {
  const keyring = testKeyring();

  it('encrypts then decrypts', () => {
    const b = binding();
    const sealed = sealSecret(keyring, b, TOKEN);
    expect(openSecret(keyring, b, sealed)).toBe(TOKEN);
    expect(openSecret(keyring, b, sealed)).toBe(TOKEN);
  });

  it('stores the documented sizes and never the value', () => {
    const sealed = sealSecret(keyring, binding(), TOKEN);
    expect(sealed.iv).toHaveLength(IV_BYTES);
    expect(sealed.authTag).toHaveLength(AUTH_TAG_BYTES);
    expect(sealed.wrappedKey).toHaveLength(WRAPPED_KEY_BYTES);
    expect(sealed.ciphertext).toHaveLength(Buffer.byteLength(TOKEN));
    expect(sealed.keyVersion).toBe('v1');
    const all = Buffer.concat([sealed.ciphertext, sealed.iv, sealed.authTag, sealed.wrappedKey]);
    expect(all.includes(Buffer.from(TOKEN))).toBe(false);
  });

  it('uses a new data key and IV every time', () => {
    const b = binding();
    const one = sealSecret(keyring, b, TOKEN);
    const two = sealSecret(keyring, b, TOKEN);
    expect(Buffer.from(one.iv).equals(Buffer.from(two.iv))).toBe(false);
    expect(Buffer.from(one.ciphertext).equals(Buffer.from(two.ciphertext))).toBe(false);
    expect(Buffer.from(one.wrappedKey).equals(Buffer.from(two.wrappedKey))).toBe(false);
  });

  it('handles Unicode and the maximum size', () => {
    const b = binding();
    expect(openSecret(keyring, b, sealSecret(keyring, b, 'तोकन-🔑'))).toBe('तोकन-🔑');
    const big = 'x'.repeat(MAX_SECRET_BYTES);
    expect(openSecret(keyring, b, sealSecret(keyring, b, big))).toBe(big);
  });

  it('refuses empty or oversized values and bad bindings', () => {
    expect(reasonOf(() => sealSecret(keyring, binding(), ''))).toBe('invalid_input');
    expect(reasonOf(() => sealSecret(keyring, binding(), 'x'.repeat(MAX_SECRET_BYTES + 1)))).toBe(
      'invalid_input',
    );
    expect(reasonOf(() => sealSecret(keyring, { ...binding(), businessId: 'abc' }, TOKEN))).toBe(
      'invalid_input',
    );
    expect(
      reasonOf(() =>
        sealSecret(keyring, { ...binding(), secretId: randomUUID().toUpperCase() }, TOKEN),
      ),
    ).toBe('invalid_input');
    expect(reasonOf(() => sealSecret(keyring, { ...binding(), kind: 'Meta Page' }, TOKEN))).toBe(
      'invalid_input',
    );
    expect(reasonOf(() => sealSecret(keyring, { ...binding(), kind: 'meta\0x' }, TOKEN))).toBe(
      'invalid_input',
    );
  });

  describe('tampering fails', () => {
    const b = binding();
    const sealed = sealSecret(keyring, b, TOKEN);
    const cases: [string, SealedSecret][] = [
      ['ciphertext (first byte)', { ...sealed, ciphertext: flip(sealed.ciphertext) }],
      [
        'ciphertext (last byte)',
        { ...sealed, ciphertext: flip(sealed.ciphertext, sealed.ciphertext.length - 1) },
      ],
      ['ciphertext (truncated)', { ...sealed, ciphertext: sealed.ciphertext.subarray(1) }],
      ['IV', { ...sealed, iv: flip(sealed.iv) }],
      ['auth tag', { ...sealed, authTag: flip(sealed.authTag, 15) }],
      ['wrapped key: wrap IV', { ...sealed, wrappedKey: flip(sealed.wrappedKey, 0) }],
      ['wrapped key: encrypted data key', { ...sealed, wrappedKey: flip(sealed.wrappedKey, 20) }],
      ['wrapped key: wrap tag', { ...sealed, wrappedKey: flip(sealed.wrappedKey, 59) }],
    ];
    it.each(cases)('%s', (_what, tampered) => {
      expect(reasonOf(() => openSecret(keyring, b, tampered))).toBe('decrypt_failed');
    });

    it('a short (truncated) auth tag is refused, not accepted as a short GCM tag', () => {
      for (const length of [4, 8, 12, 15]) {
        expect(
          reasonOf(() =>
            openSecret(keyring, b, { ...sealed, authTag: sealed.authTag.subarray(0, length) }),
          ),
        ).toBe('malformed');
      }
    });

    it('wrong-length IV or wrapped key is refused', () => {
      expect(reasonOf(() => openSecret(keyring, b, { ...sealed, iv: randomBytes(16) }))).toBe(
        'malformed',
      );
      expect(
        reasonOf(() =>
          openSecret(keyring, b, { ...sealed, wrappedKey: sealed.wrappedKey.subarray(0, 59) }),
        ),
      ).toBe('malformed');
    });

    it('parts swapped between two secrets fail', () => {
      const other = sealSecret(keyring, b, 'another-token-value');
      expect(
        reasonOf(() => openSecret(keyring, b, { ...sealed, wrappedKey: other.wrappedKey })),
      ).toBe('decrypt_failed');
      expect(
        reasonOf(() => openSecret(keyring, b, { ...sealed, ciphertext: other.ciphertext })),
      ).toBe('decrypt_failed');
    });
  });

  describe('the value is bound to business, secret ID and kind', () => {
    const b = binding();
    const sealed = sealSecret(keyring, b, TOKEN);
    it.each<[string, SecretBinding]>([
      ['another business', { ...b, businessId: randomUUID() }],
      ['another secret ID (copied to another row)', { ...b, secretId: randomUUID() }],
      ['another kind', { ...b, kind: 'meta_page' }],
    ])('%s fails', (_what, wrong) => {
      expect(reasonOf(() => openSecret(keyring, wrong, sealed))).toBe('decrypt_failed');
    });
  });

  it('the wrong master key fails; a missing version is reported as such', () => {
    const b = binding();
    const sealed = sealSecret(keyring, b, TOKEN);
    expect(reasonOf(() => openSecret(testKeyring(), b, sealed))).toBe('decrypt_failed');
    expect(reasonOf(() => openSecret(keyring, b, { ...sealed, keyVersion: 'v2' }))).toBe(
      'unknown_key_version',
    );
  });

  it('changing the stored key version is detected even when that version exists', () => {
    const k1 = randomBytes(32).toString('base64');
    const ring = testKeyring({ v1: k1, v2: randomBytes(32).toString('base64') }, 'v1');
    const b = binding();
    const sealed = sealSecret(ring, b, TOKEN);
    expect(reasonOf(() => openSecret(ring, b, { ...sealed, keyVersion: 'v2' }))).toBe(
      'decrypt_failed',
    );
  });

  it('errors never contain the value, keys or crypto details', () => {
    const b = binding();
    const sealed = sealSecret(keyring, b, TOKEN);
    try {
      openSecret(keyring, { ...b, kind: 'google' }, sealed);
    } catch (error) {
      expect(error).toBeInstanceOf(VaultError);
      const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
      expect(text).not.toContain(TOKEN);
      expect(text).not.toMatch(/authenticate|openssl/i);
      expect((error as Error).cause).toBeUndefined();
    }
  });
});

describe('rewrapDataKey (master key rotation)', () => {
  const k1 = randomBytes(32).toString('base64');
  const k2 = randomBytes(32).toString('base64');
  const before = testKeyring({ v1: k1 }, 'v1');
  const during = testKeyring({ v1: k1, v2: k2 }, 'v2');
  const after = testKeyring({ v2: k2 }, 'v2');

  it('an old master version still decrypts once a new one is active', () => {
    const b = binding();
    const sealed = sealSecret(before, b, TOKEN);
    expect(openSecret(during, b, sealed)).toBe(TOKEN);
    expect(sealSecret(during, b, TOKEN).keyVersion).toBe('v2');
  });

  it('re-wraps the data key under the active version without touching the ciphertext', () => {
    const b = binding();
    const sealed = sealSecret(before, b, TOKEN);
    const rewrapped = rewrapDataKey(during, b, sealed);
    expect(rewrapped.keyVersion).toBe('v2');
    const moved = { ...sealed, ...rewrapped };
    expect(openSecret(during, b, moved)).toBe(TOKEN);
    // After rotation the old version can be removed.
    expect(openSecret(after, b, moved)).toBe(TOKEN);
    expect(reasonOf(() => openSecret(after, b, sealed))).toBe('unknown_key_version');
  });

  it('refuses to re-wrap for another binding', () => {
    const b = binding();
    const sealed = sealSecret(before, b, TOKEN);
    expect(reasonOf(() => rewrapDataKey(during, { ...b, businessId: randomUUID() }, sealed))).toBe(
      'decrypt_failed',
    );
  });
});
