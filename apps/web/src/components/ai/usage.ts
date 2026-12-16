/**
 * Display-only data for the AI usage card. These are not API types: Dev A's AI usage contract
 * does not exist yet (apps/web/docs/contract-requests/ai-usage-and-estimate.md). When it lands, an
 * adapter maps the parsed response to `AiUsage`, and nothing in the components changes.
 *
 * Every number may be missing (null) or invalid (NaN): the card then shows "—" for it instead
 * of a wrong value. Credits only: no tokens, models or costs (V1 plan 9.8).
 */
import { isAllowanceLevel, type AllowanceLevel } from './allowance';

export type AiUsageFeature = {
  /** The server's feature (task) key. Shown only when the server sends no label. */
  feature: string;
  /** The user-facing name sent by the server. Missing or blank shows "Unnamed feature". */
  label?: string | null | undefined;
  credits: number | null;
};

export type AiUsageDay = {
  /** A calendar day, "YYYY-MM-DD", already in the business's timezone. */
  date: string;
  credits: number | null;
};

export type AiUsage = {
  /** The billing period, as server timestamps (ISO 8601). */
  periodStart: string | null;
  periodEnd: string | null;
  creditsUsed: number | null;
  allowanceCredits: number | null;
  /** Exact percent used from the server (82.4 means 82.4%). Can be above 100. */
  percentUsed: number | null;
  creditsRemaining: number | null;
  /** The server's allowance level. The card never works it out from the percentage. */
  level: AllowanceLevel | null;
  byFeature: readonly AiUsageFeature[];
  byDay: readonly AiUsageDay[];
};

/** Fallback when the server sends no feature label. Not a guess at the feature's name. */
export const UNNAMED_FEATURE = 'Unnamed feature';

/** The number when it is finite, else null (missing, NaN or Infinity). */
export function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The level when it is one the web app knows, else null (shown without a status). */
export function knownLevel(level: unknown): AllowanceLevel | null {
  return isAllowanceLevel(level) ? level : null;
}

export function featureLabel(feature: AiUsageFeature): string {
  const label = feature.label?.trim();
  return label ? label : UNNAMED_FEATURE;
}

/** Features by credits, largest first; features without a valid number go last. */
export function rankFeatures(features: readonly AiUsageFeature[]): AiUsageFeature[] {
  return [...features].sort(
    (a, b) =>
      (finiteOrNull(b.credits) ?? Number.NEGATIVE_INFINITY) -
      (finiteOrNull(a.credits) ?? Number.NEGATIVE_INFINITY),
  );
}

/**
 * True when nothing was used this period: zero credits and no feature or day with credits. A
 * missing creditsUsed is not "empty", it is unknown, so the card still shows what it has.
 */
export function isUsageEmpty(usage: AiUsage): boolean {
  const used = finiteOrNull(usage.creditsUsed);
  const hasCredits = (rows: readonly { credits: number | null }[]) =>
    rows.some((row) => (finiteOrNull(row.credits) ?? 0) > 0);
  return used === 0 && !hasCredits(usage.byFeature) && !hasCredits(usage.byDay);
}
