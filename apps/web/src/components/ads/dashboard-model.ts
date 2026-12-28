/** How the numbers of the Meta Ads dashboard are named, written and judged (contracts shared/meta-dashboard.ts). */
import {
  META_DASHBOARD_LIMITS,
  type MetaDashboardCurrency,
  type MetaDashboardMetric,
  type MetaPace,
  type Money,
} from '@marketing-os/contracts';
import type { BadgeTone } from '@/components/ui/badge';
import type { DashboardDays } from '@/lib/api/endpoints-meta-dashboard';
import { NO_VALUE, formatMoney, formatNumber, formatRate } from '@/lib/format';

type Meaning = 'better' | 'worse' | 'neutral';

/** In the order they are shown. `rise`: what more of it means for the business. */
export const METRICS: readonly {
  metric: MetaDashboardMetric;
  label: string;
  rise: Meaning;
}[] = [
  // More spend can be the plan, and so can seeing an ad more often.
  { metric: 'spent', label: 'Spent', rise: 'neutral' },
  { metric: 'leads', label: 'Leads', rise: 'better' },
  { metric: 'costPerLead', label: 'Cost per lead', rise: 'worse' },
  { metric: 'impressions', label: 'Impressions', rise: 'better' },
  // Facebook counts people per day; days cannot be added up.
  { metric: 'dailyReach', label: 'Reach (daily average)', rise: 'better' },
  { metric: 'dailyFrequency', label: 'Frequency (daily average)', rise: 'neutral' },
  { metric: 'clicks', label: 'Clicks', rise: 'better' },
  { metric: 'ctr', label: 'Click rate (CTR)', rise: 'better' },
  { metric: 'cpm', label: 'Cost per 1,000 impressions (CPM)', rise: 'worse' },
];

export function metricText(
  metric: MetaDashboardMetric,
  value: Money | number | null,
  locale: string,
): string {
  if (value === null) return NO_VALUE;
  if (typeof value !== 'number') return formatMoney(value, locale);
  if (metric === 'ctr') return formatRate(value, locale);
  return formatNumber(value, locale, metric === 'dailyFrequency' ? 2 : 0);
}

const OPPOSITE: Readonly<Record<Meaning, Meaning>> = {
  better: 'worse',
  worse: 'better',
  neutral: 'neutral',
};

/** The difference with the days before, in words; null when there is nothing to compare with. */
export function changeView(
  metric: MetaDashboardMetric,
  change: number | null,
  locale: string,
): { text: string; meaning: Meaning } | null {
  if (change === null) return null;
  if (change === 0) return { text: 'No change', meaning: 'neutral' };
  const rise = METRICS.find((item) => item.metric === metric)?.rise ?? 'neutral';
  return {
    text: `${formatRate(Math.abs(change), locale, 1)} ${change > 0 ? 'higher' : 'lower'}`,
    meaning: change > 0 ? rise : OPPOSITE[rise],
  };
}

export const CAMPAIGN_PACE: Readonly<Record<MetaPace, { label: string; tone: BadgeTone }>> = {
  slow: { label: 'Slower than planned', tone: 'warning' },
  on_track: { label: 'On track', tone: 'success' },
  fast: { label: 'Faster than planned', tone: 'warning' },
};

export type Column = { from: string; to: string; value: number };
type Day = MetaDashboardCurrency['byDay'][number];

/** More columns than this get too thin to read on a phone. */
const DAY_COLUMNS_MAX = 62;
const WEEK = 7;

/** A column per day, or per seven days for a longer period. The last week can be a shorter one. */
export function columnsOf(
  days: readonly Day[],
  metric: 'spent' | 'leads',
): { by: 'day' | 'week'; columns: Column[] } {
  const by = days.length > DAY_COLUMNS_MAX ? 'week' : 'day';
  const size = by === 'week' ? WEEK : 1;
  const columns: Column[] = [];
  days.forEach((day, index) => {
    const value = metric === 'spent' ? day.spent.amountMinor : day.leads;
    const last = columns.at(-1);
    if (last === undefined || index % size === 0) {
      columns.push({ from: day.date, to: day.date, value });
    } else {
      last.to = day.date;
      last.value += value;
    }
  });
  return { by, columns };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Why these days cannot be shown, as the server would refuse them; null when they can. */
export function periodProblem({ from, to }: DashboardDays): string | null {
  if (from === '' || to === '') return 'Choose both days.';
  // Days are written so that their text is in order.
  if (from > to) return 'Choose a last day that is not before the first one.';
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  return days > META_DASHBOARD_LIMITS.maxDays
    ? `Choose at most ${String(META_DASHBOARD_LIMITS.maxDays)} days.`
    : null;
}
