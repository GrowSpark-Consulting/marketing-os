/**
 * The monthly AI allowance as the web app shows it. The server decides the level (Week 1 Backend
 * Plan, day 4: one rule, allowAiTask) and the web app only displays it: no thresholds live here,
 * and nothing in the browser allows or blocks an AI task (CLAUDE.md rule 21, "Security" in the
 * Frontend Plan).
 *
 * Display-only types: they describe what the components draw, not the API. When Dev A's AI usage
 * contract lands, an adapter maps its response to these (see
 * docs/contract-requests/ai-usage-and-estimate.md).
 */

/**
 * - `ok`: under the warning level.
 * - `warning`: the server's warning level (80% in the V1 plan, 9.8). Everything still runs.
 * - `reached`: the allowance is used up (100%). Heavy tasks are blocked by the server; light and
 *   medium tasks and revenue-critical work keep running.
 */
export const ALLOWANCE_LEVELS = ['ok', 'warning', 'reached'] as const;
export type AllowanceLevel = (typeof ALLOWANCE_LEVELS)[number];

export function isAllowanceLevel(value: unknown): value is AllowanceLevel {
  return typeof value === 'string' && (ALLOWANCE_LEVELS as readonly string[]).includes(value);
}

/** Design-system tone for each level: meter fill, badge and banner colours. */
export type AllowanceTone = 'brand' | 'warning' | 'danger';

export const ALLOWANCE_TONE: Record<AllowanceLevel, AllowanceTone> = {
  ok: 'brand',
  warning: 'warning',
  reached: 'danger',
};

/** Short status text next to the meter. Colour is never the only signal (WCAG 1.4.1). */
export const ALLOWANCE_LABEL: Record<AllowanceLevel, string> = {
  ok: 'Within allowance',
  warning: 'Running low',
  reached: 'Allowance used up',
};

/**
 * How full to draw a meter for `percent` (0–100). Usage can pass 100% (light and medium tasks keep
 * running), and the bar then stays full; the number beside it shows the real value.
 */
export function meterFill(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  return Math.min(percent, 100);
}
