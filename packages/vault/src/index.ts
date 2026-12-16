/**
 * @marketing-os/vault: encrypted storage for connected-account tokens (Meta, Google, LinkedIn,
 * WhatsApp) with envelope encryption (Week 1 plan day 4; CLAUDE.md rule 9; D13).
 */
export {
  AUTH_TAG_BYTES,
  DATA_KEY_BYTES,
  IV_BYTES,
  MAX_SECRET_BYTES,
  openSecret,
  rewrapDataKey,
  sealSecret,
  VaultError,
  WRAPPED_KEY_BYTES,
  type SealedSecret,
  type SecretBinding,
  type VaultErrorReason,
  type WrappedDataKey,
} from './envelope.js';
export {
  rotateMasterKey,
  type RewrapCandidate,
  type RewrapStore,
  type RotationReport,
} from './rotation.js';
export {
  createVault,
  listSecretsInputSchema,
  markStatusInputSchema,
  putSecretInputSchema,
  rotateSecretInputSchema,
  secretKindSchema,
  type ListSecretsInput,
  type MarkStatusInput,
  type PutSecretInput,
  type RotateSecretInput,
  type SecretChangeEvent,
  type SecretInfo,
  type Vault,
  type VaultOptions,
} from './vault.js';
