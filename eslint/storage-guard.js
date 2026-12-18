// @ts-check
/**
 * Storage guard (D20; CLAUDE.md "Files go only through packages/storage"): only packages/storage
 * talks to object storage or reads its credentials. Modules use `Storage` from @marketing-os/storage
 * (keys from the context, signed links), never the S3 SDK.
 */

/** Object storage SDK packages (exact names and subpaths). */
export const STORAGE_SDK_PATTERNS = ['@aws-sdk/*', '@aws-sdk/**', '@smithy/*', '@smithy/**'];

/** Files allowed to import the storage SDK. */
export const STORAGE_FILES = ['packages/storage/**'];

export const storageGuardMessage =
  'Only packages/storage may use the object storage SDK (D20). Use Storage from @marketing-os/storage.';

/**
 * Adds the storage restriction to a `no-restricted-imports` rule entry (ESLint does not merge
 * options of the same rule across config blocks, so the guards are combined here).
 * @param {import('eslint').Linter.RuleEntry | undefined} existing
 * @returns {import('eslint').Linter.RuleEntry}
 */
export function withStorageGuard(existing) {
  /** @type {{ paths?: unknown[], patterns?: unknown[] }} */
  const options =
    Array.isArray(existing) && typeof existing[1] === 'object' && existing[1] !== null
      ? /** @type {{ paths?: unknown[], patterns?: unknown[] }} */ (existing[1])
      : {};
  return [
    'error',
    {
      ...options,
      patterns: [
        ...(options.patterns ?? []),
        { group: STORAGE_SDK_PATTERNS, message: storageGuardMessage },
      ],
    },
  ];
}
