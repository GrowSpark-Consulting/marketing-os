/**
 * Maps Dev A's AI responses (packages/contracts/src/shared/ai.ts) to the AI components' display
 * props. The components stay display-only; these adapters are the one place that knows the API
 * field names.
 */
import type { AiEstimate, AiUsage as AiUsageResponse } from '@marketing-os/contracts';
import { isAiPaused } from '@/lib/api/errors';
import type { DataState } from '@/lib/api/hooks';
import type { AiPausedStatus } from './ai-paused-banner';
import type { HeavyTaskAllowance, HeavyTaskEstimate } from './heavy-task-notice';
import type { AiUsage } from './usage';

/**
 * The API's period is [periodStart, periodEnd): periodEnd is midnight at the start of next month.
 * The card shows the last day of this month, so it gets the instant just before periodEnd.
 */
function inclusiveEnd(periodEnd: string): string {
  const ms = Date.parse(periodEnd);
  return Number.isNaN(ms) ? periodEnd : new Date(ms - 1).toISOString();
}

/** GET …/ai/usage → the usage card. `task` is the feature key; `label` is what users read. */
export function toAiUsage(usage: AiUsageResponse): AiUsage {
  return {
    periodStart: usage.periodStart,
    periodEnd: inclusiveEnd(usage.periodEnd),
    creditsUsed: usage.creditsUsed,
    allowanceCredits: usage.allowanceCredits,
    percentUsed: usage.percentUsed,
    creditsRemaining: usage.creditsRemaining,
    level: usage.level,
    byFeature: usage.byFeature.map(({ task, label, credits }) => ({
      feature: task,
      label,
      credits,
    })),
    byDay: usage.byDay.map(({ date, credits }) => ({ date, credits })),
  };
}

/** The same load state, with the usage mapped for the card. */
export function toAiUsageState(state: DataState<AiUsageResponse>): DataState<AiUsage> {
  return state.status === 'success' ? { status: 'success', data: toAiUsage(state.data) } : state;
}

/** POST …/ai/estimate (or the estimate inside a 428 AI_CONFIRM_REQUIRED) → the heavy-task notice. */
export function toHeavyTaskEstimate(estimate: AiEstimate): HeavyTaskEstimate {
  return {
    estimatedCredits: estimate.estimatedCredits,
    percentOfAllowance: estimate.percentOfAllowance,
    blocked: estimate.blocked,
  };
}

/** The notice's allowance context from the estimate (its level; the credits come from usage). */
export function toHeavyTaskAllowance(
  estimate: AiEstimate,
  usage?: AiUsageResponse | null,
): HeavyTaskAllowance {
  return { allowanceCredits: usage?.allowanceCredits ?? null, level: estimate.level };
}

/**
 * Whether AI is paused, from GET …/ai/usage: `aiPaused` on success, and a 503 with reason
 * `ai_paused` also counts as paused. Any other failure is "could not be checked", never "paused".
 */
export function toAiPausedStatus(state: DataState<AiUsageResponse>): AiPausedStatus {
  if (state.status === 'loading') return 'loading';
  if (state.status === 'error') return isAiPaused(state.error) ? 'paused' : 'unavailable';
  return state.data.aiPaused ? 'paused' : 'active';
}
