/**
 * Envelope encryption for one secret (Week 1 plan day 4; CLAUDE.md rule 9; D13). Node's built-in
 * crypto only, standard AES-256-GCM, nothing home-made:
 *
 * 1. A new random 32-byte data key for every secret (and for every new value of a secret).
 * 2. The value is encrypted with AES-256-GCM under the data key, a fresh random 12-byte IV and a
 *    16-byte tag. The additional authenticated data (AAD) binds it to business ID + secret ID +
 *    kind, so a ciphertext copied to another row, business or kind fails to decrypt.
 * 3. The data key is wrapped (encrypted) with AES-256-GCM under the active master key, with its own
 *    fresh 12-byte IV and an AAD of business ID + secret ID + kind + master key version.
 *    wrappedKey = wrap IV (12) ‖ encrypted data key (32) ‖ wrap tag (16) = 60 bytes.
 * 4. Stored: ciphertext, IV, auth tag, wrapped data key and the master key version.
 *
 * Re-wrapping (master key rotation) decrypts only the data key and wraps it again under the active
 * master key; the ciphertext, IV and tag of the secret itself are not touched.
 *
 * Errors never carry a value, a key, or the underlying crypto error: only what failed.
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  type CipherGCM,
  type DecipherGCM,
  type KeyObject,
} from 'node:crypto';
import type { VaultKeyring } from '@marketing-os/core';

const ALGORITHM = 'aes-256-gcm';
export const DATA_KEY_BYTES = 32;
export const IV_BYTES = 12;
export const AUTH_TAG_BYTES = 16;
export const WRAPPED_KEY_BYTES = IV_BYTES + DATA_KEY_BYTES + AUTH_TAG_BYTES;
/** Largest value the vault stores (UTF-8 bytes). Provider tokens are well under 4 KB. */
export const MAX_SECRET_BYTES = 16 * 1024;

/** Domain-separation labels: a data-key wrap can never be mistaken for a secret, or vice versa. */
const SECRET_AAD_LABEL = 'marketing-os/vault/secret/v1';
const DATA_KEY_AAD_LABEL = 'marketing-os/vault/data-key/v1';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KIND_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

export type VaultErrorReason =
  /** Wrong business, secret ID or kind; tampered or swapped bytes; wrong master key. */
  | 'decrypt_failed'
  /** The stored master key version is not in VAULT_MASTER_KEYS. */
  | 'unknown_key_version'
  /** Stored bytes have the wrong length (corrupted row). */
  | 'malformed'
  /** Bad input from our own code (empty value, too long, not a UUID). */
  | 'invalid_input'
  /** The secret was revoked: its key material is gone. */
  | 'revoked'
  /** A user other than an Owner with a recent sign-in tried to change a secret (rule 12). */
  | 'not_allowed';

/**
 * A vault failure. The message says what failed, never a value or key. No `cause` is attached, so
 * no crypto library detail reaches logs or Sentry.
 */
export class VaultError extends Error {
  readonly reason: VaultErrorReason;

  constructor(reason: VaultErrorReason, message: string) {
    super(message);
    this.name = 'VaultError';
    this.reason = reason;
  }
}

/** What the encryption is bound to. IDs are lower-case UUIDs; kind is a short snake_case name. */
export interface SecretBinding {
  businessId: string;
  secretId: string;
  kind: string;
}

export interface SealedSecret {
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authTag: Uint8Array;
  wrappedKey: Uint8Array;
  keyVersion: string;
}

export interface WrappedDataKey {
  wrappedKey: Uint8Array;
  keyVersion: string;
}

function checkBinding(binding: SecretBinding): void {
  if (!UUID_PATTERN.test(binding.businessId) || !UUID_PATTERN.test(binding.secretId)) {
    throw new VaultError('invalid_input', 'Business ID and secret ID must be lower-case UUIDs.');
  }
  if (!KIND_PATTERN.test(binding.kind)) {
    throw new VaultError('invalid_input', 'The secret kind is invalid.');
  }
}

/**
 * The AAD parts are separated by NUL, which cannot occur in a UUID, a kind or a version (all
 * checked), so two different bindings never produce the same AAD.
 */
function secretAad(binding: SecretBinding): Buffer {
  return Buffer.from(
    [SECRET_AAD_LABEL, binding.businessId, binding.secretId, binding.kind].join('\0'),
    'utf8',
  );
}

function dataKeyAad(binding: SecretBinding, keyVersion: string): Buffer {
  return Buffer.from(
    [DATA_KEY_AAD_LABEL, binding.businessId, binding.secretId, binding.kind, keyVersion].join('\0'),
    'utf8',
  );
}

/** A Buffer view of stored bytes (Prisma returns Uint8Array) without copying. */
function view(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function encrypt(key: KeyObject | Buffer, plaintext: Buffer, aad: Buffer) {
  const iv = randomBytes(IV_BYTES);
  const cipher: CipherGCM = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, ciphertext, authTag: cipher.getAuthTag() };
}

/**
 * AES-256-GCM decryption. `authTagLength` makes Node refuse any tag that is not exactly 16 bytes
 * (no short-tag forgeries, DEP0182). Any failure becomes one generic VaultError.
 */
function decrypt(
  key: KeyObject | Buffer,
  iv: Buffer,
  ciphertext: Buffer,
  authTag: Buffer,
  aad: Buffer,
  what: string,
): Buffer {
  try {
    const decipher: DecipherGCM = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new VaultError('decrypt_failed', `The ${what} could not be decrypted.`);
  }
}

function masterKey(keyring: VaultKeyring, version: string): KeyObject {
  const key = keyring.key(version);
  if (key === undefined) {
    throw new VaultError(
      'unknown_key_version',
      `Master key version ${/^v[0-9]{1,6}$/.test(version) ? version : '(invalid)'} is not configured in VAULT_MASTER_KEYS.`,
    );
  }
  return key;
}

function wrap(keyring: VaultKeyring, binding: SecretBinding, dataKey: Buffer): WrappedDataKey {
  const keyVersion = keyring.activeVersion;
  const { iv, ciphertext, authTag } = encrypt(
    masterKey(keyring, keyVersion),
    dataKey,
    dataKeyAad(binding, keyVersion),
  );
  return { wrappedKey: Buffer.concat([iv, ciphertext, authTag]), keyVersion };
}

function unwrap(keyring: VaultKeyring, binding: SecretBinding, wrapped: WrappedDataKey): Buffer {
  const bytes = view(wrapped.wrappedKey);
  if (bytes.length !== WRAPPED_KEY_BYTES) {
    throw new VaultError('malformed', 'The wrapped data key has the wrong length.');
  }
  const key = masterKey(keyring, wrapped.keyVersion);
  return decrypt(
    key,
    bytes.subarray(0, IV_BYTES),
    bytes.subarray(IV_BYTES, IV_BYTES + DATA_KEY_BYTES),
    bytes.subarray(IV_BYTES + DATA_KEY_BYTES),
    dataKeyAad(binding, wrapped.keyVersion),
    'data key',
  );
}

/** Encrypts a value for one secret row with a new data key under the active master key. */
export function sealSecret(
  keyring: VaultKeyring,
  binding: SecretBinding,
  value: string,
): SealedSecret {
  checkBinding(binding);
  if (typeof value !== 'string' || value.length === 0) {
    throw new VaultError('invalid_input', 'The secret value must be a non-empty string.');
  }
  const plaintext = Buffer.from(value, 'utf8');
  if (plaintext.length > MAX_SECRET_BYTES) {
    plaintext.fill(0);
    throw new VaultError(
      'invalid_input',
      `The secret value is longer than ${MAX_SECRET_BYTES} bytes.`,
    );
  }
  const dataKey = randomBytes(DATA_KEY_BYTES);
  try {
    const { iv, ciphertext, authTag } = encrypt(dataKey, plaintext, secretAad(binding));
    return { ciphertext, iv, authTag, ...wrap(keyring, binding, dataKey) };
  } finally {
    // Best effort: the JS string `value` itself cannot be wiped.
    dataKey.fill(0);
    plaintext.fill(0);
  }
}

/** Decrypts a sealed secret in memory. Throws VaultError if anything does not match. */
export function openSecret(
  keyring: VaultKeyring,
  binding: SecretBinding,
  sealed: SealedSecret,
): string {
  checkBinding(binding);
  const iv = view(sealed.iv);
  const authTag = view(sealed.authTag);
  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new VaultError('malformed', 'The IV or auth tag has the wrong length.');
  }
  const dataKey = unwrap(keyring, binding, sealed);
  try {
    const plaintext = decrypt(
      dataKey,
      iv,
      view(sealed.ciphertext),
      authTag,
      secretAad(binding),
      'secret',
    );
    try {
      return plaintext.toString('utf8');
    } finally {
      plaintext.fill(0);
    }
  } finally {
    dataKey.fill(0);
  }
}

/**
 * Master key rotation for one row: unwraps the data key (with whatever version wrapped it) and wraps
 * it again under the active version. The secret's ciphertext, IV and tag stay as they are.
 */
export function rewrapDataKey(
  keyring: VaultKeyring,
  binding: SecretBinding,
  wrapped: WrappedDataKey,
): WrappedDataKey {
  checkBinding(binding);
  const dataKey = unwrap(keyring, binding, wrapped);
  try {
    return wrap(keyring, binding, dataKey);
  } finally {
    dataKey.fill(0);
  }
}
