// @ts-check
/**
 * AI guard (CLAUDE.md rule 20; Week 1 plan day 5): every AI call goes through packages/ai (models
 * from data, allowance, metering). Only packages/ai may import the OpenAI SDK; modules call task
 * names through createAi from @marketing-os/ai.
 */

/** Provider SDK packages (exact names and subpaths). */
export const AI_PROVIDER_PATTERNS = ['openai', 'openai/*', 'openai/**'];

/** Files allowed to import the provider SDK. */
export const AI_LAYER_FILES = ['packages/ai/**'];

export const aiGuardMessage =
  'Only packages/ai may use the OpenAI SDK (CLAUDE.md rule 20). Call a task through createAi ' +
  'from @marketing-os/ai.';

/**
 * Adds the AI restriction to a `no-restricted-imports` rule entry (ESLint does not merge options of
 * the same rule across config blocks, so the guards are combined here).
 * @param {import('eslint').Linter.RuleEntry | undefined} existing
 * @returns {import('eslint').Linter.RuleEntry}
 */
export function withAiGuard(existing) {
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
        { group: AI_PROVIDER_PATTERNS, message: aiGuardMessage },
      ],
    },
  ];
}
