// @ts-check
/**
 * Sign-in guard (D1; Week 1 plan day 3): nothing outside the sign-in adapter
 * (packages/core/src/sign-in/) may know which provider we use, so only that folder may import the
 * provider's SDK. The rest of the code depends on the SignInAdapter interface.
 */

/** Provider SDK packages (exact names and subpaths). */
export const SIGN_IN_PROVIDER_PATTERNS = ['@clerk/*', '@clerk/**'];

/** Files allowed to import the provider SDK. */
export const SIGN_IN_ADAPTER_FILES = ['packages/core/src/sign-in/**'];

export const signInGuardMessage =
  'Only packages/core/src/sign-in may use the sign-in provider SDK (D1). ' +
  'Depend on the SignInAdapter interface from @marketing-os/core.';

/**
 * Merges the sign-in restriction into a `no-restricted-imports` rule entry (ESLint does not merge
 * options of the same rule across config blocks, so the guards are combined here).
 * @param {import('eslint').Linter.RuleEntry | undefined} existing
 * @returns {import('eslint').Linter.RuleEntry}
 */
export function withSignInGuard(existing) {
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
        { group: SIGN_IN_PROVIDER_PATTERNS, message: signInGuardMessage },
      ],
    },
  ];
}
