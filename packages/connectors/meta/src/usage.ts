/**
 * Meta's usage headers (Graph API and Marketing API rate-limiting docs, read 23 Dec 2026):
 *
 * - `X-App-Usage`: `{ call_count, total_time, total_cputime }`, percentages of the app's limit.
 * - `X-Business-Use-Case-Usage`: `{ <business id>: [{ type, call_count, total_cputime, total_time,
 *   estimated_time_to_regain_access (minutes), ads_api_access_tier }] }`.
 * - `X-Ad-Account-Usage`: `{ acc_id_util_pct, reset_time_duration (seconds), ads_api_access_tier }`.
 *
 * We read the highest percentage and the longest "come back in" time. Malformed headers are ignored.
 */

export interface MetaUsage {
  /** Highest usage percentage across every header (0 when none were sent). */
  maxPercent: number;
  /** Seconds until access is back, when Meta says (0 when it does not). */
  regainSeconds: number;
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
  const percents: number[] = [0];
  let regainSeconds = 0;

  percents.push(...percentsOf(parseJson(headers.get('x-app-usage'))));

  const buc = parseJson(headers.get('x-business-use-case-usage'));
  if (typeof buc === 'object' && buc !== null) {
    for (const entries of Object.values(buc as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        percents.push(...percentsOf(entry));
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
    percents.push(pct);
    if (pct >= 100) regainSeconds = Math.max(regainSeconds, num(a['reset_time_duration']));
  }

  return { maxPercent: Math.max(...percents), regainSeconds };
}
