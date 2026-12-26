/**
 * Meta's usage headers (Graph API and Marketing API rate-limiting docs, read 23 Dec 2026):
 *
 * - `X-App-Usage`: `{ call_count, total_time, total_cputime }`, percentages of the app's limit.
 * - `X-Business-Use-Case-Usage`: `{ <business id>: [{ type, call_count, total_cputime, total_time,
 *   estimated_time_to_regain_access (minutes), ads_api_access_tier }] }`.
 * - `X-Ad-Account-Usage`: `{ acc_id_util_pct, reset_time_duration (seconds), ads_api_access_tier }`.
 *
 * We read the highest percentage and the longest "come back in" time. Malformed headers are ignored.
 *
 * Day 15 splits them by whose limit it is (the per-ad-account limiter, limiter.ts): `app` is the
 * app-wide limit (X-App-Usage), shared by every business; `scoped` is the limit of what the call was
 * for (X-Business-Use-Case-Usage and X-Ad-Account-Usage: an ad account or a Page), so one busy ad
 * account slows down only its own calls.
 */

export interface UsageLevel {
  /** Highest percentage (0 when no header was sent). */
  maxPercent: number;
  /** Seconds until access is back, when Meta says (0 when it does not). */
  regainSeconds: number;
}

export interface MetaUsage {
  /** Highest usage percentage across every header (0 when none were sent). */
  maxPercent: number;
  /** Seconds until access is back, when Meta says (0 when it does not). */
  regainSeconds: number;
  /** X-App-Usage only (day 15). */
  app: UsageLevel;
  /** X-Business-Use-Case-Usage and X-Ad-Account-Usage (day 15). */
  scoped: UsageLevel;
  /** Whether Meta sent any usage header at all. */
  reported: boolean;
}

function parseJson(value: string | null): unknown {
  if (value === null || value.length > 10_000) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function percentsOf(record: unknown): number[] {
  if (typeof record !== 'object' || record === null) return [];
  const r = record as Record<string, unknown>;
  return [num(r['call_count']), num(r['total_time']), num(r['total_cputime'])];
}

export function readUsage(headers: Pick<Headers, 'get'>): MetaUsage {
  const appRaw = parseJson(headers.get('x-app-usage'));
  const app: UsageLevel = { maxPercent: Math.max(0, ...percentsOf(appRaw)), regainSeconds: 0 };
  const scopedPercents: number[] = [0];
  let regainSeconds = 0;

  const buc = parseJson(headers.get('x-business-use-case-usage'));
  if (typeof buc === 'object' && buc !== null) {
    for (const entries of Object.values(buc as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        scopedPercents.push(...percentsOf(entry));
        if (typeof entry === 'object' && entry !== null) {
          const minutes = num(
            (entry as Record<string, unknown>)['estimated_time_to_regain_access'],
          );
          regainSeconds = Math.max(regainSeconds, minutes * 60);
        }
      }
    }
  }

  const account = parseJson(headers.get('x-ad-account-usage'));
  if (typeof account === 'object' && account !== null) {
    const a = account as Record<string, unknown>;
    const pct = num(a['acc_id_util_pct']);
    scopedPercents.push(pct);
    if (pct >= 100) regainSeconds = Math.max(regainSeconds, num(a['reset_time_duration']));
  }

  const scoped: UsageLevel = { maxPercent: Math.max(...scopedPercents), regainSeconds };
  return {
    maxPercent: Math.max(app.maxPercent, scoped.maxPercent),
    regainSeconds,
    app,
    scoped,
    reported:
      (typeof appRaw === 'object' && appRaw !== null) ||
      (typeof buc === 'object' && buc !== null) ||
      (typeof account === 'object' && account !== null),
  };
}
