/** How the numbers of the main dashboard are named, written and judged (docs/metrics.md). */
import {
  MAIN_DASHBOARD_LIMITS,
  type ComparedCount,
  type ComparedMoney,
  type DashboardExplainMetric,
  type DashboardMoney,
  type LeadsSeries,
  type MainDashboard,
  type Money,
} from '@marketing-os/contracts';
import type { Days } from '@/lib/api/endpoints-dashboard';
import { NO_VALUE, formatCalendarDay, formatMoney, formatNumber, formatRate } from '@/lib/format';

export type Meaning = 'better' | 'worse' | 'neutral';
/** The word is always beside it: a colour alone says nothing to some people. */
export const MEANING_CLASS: Readonly<Record<Meaning, string>> = {
  better: 'text-success',
  worse: 'text-danger-fg',
  neutral: 'text-fg-muted',
};

export type Subject = {
  metric: DashboardExplainMetric;
  label: string;
  /** For money: which one to explain. */
  currency?: string;
};
export type Tile = Subject & {
  number: ComparedCount | ComparedMoney;
  /** What more of it means for the business. */
  rise: Meaning;
};

const moneyTile = (
  part: DashboardMoney,
  metric: 'spend' | 'costPerLead' | 'revenue' | 'costPerCustomer',
  label: string,
  rise: Meaning,
): Tile => ({ metric, label, currency: part.currency, number: part[metric], rise });

/** One group while there is one currency; else what has no currency first, then a group for each. */
export function headlineGroups({
  leads,
  customers,
  money,
}: MainDashboard['headline']): { title: string | null; tiles: Tile[] }[] {
  const leadTile: Tile = { metric: 'leads', label: 'Leads', number: leads, rise: 'better' };
  const customerTile: Tile = {
    metric: 'customers',
    label: 'Customers won',
    number: customers,
    rise: 'better',
  };
  const of = (part: DashboardMoney) =>
    [
      // More spend can be the plan.
      moneyTile(part, 'spend', 'Total spend', 'neutral'),
      moneyTile(part, 'costPerLead', 'Cost per lead', 'worse'),
      moneyTile(part, 'revenue', 'Revenue', 'better'),
      moneyTile(part, 'costPerCustomer', 'Cost per customer', 'worse'),
    ] as const;
  const [first] = money;
  if (first !== undefined && money.length === 1) {
    const [spend, perLead, revenue, perCustomer] = of(first);
    return [
      { title: null, tiles: [spend, leadTile, perLead, customerTile, revenue, perCustomer] },
    ];
  }
  return [
    { title: 'Leads and customers', tiles: [leadTile, customerTile] },
    ...money.map((part) => ({ title: `Money in ${part.currency}`, tiles: [...of(part)] })),
  ];
}

export function valueText(value: Money | number | null, locale: string): string {
  if (value === null) return NO_VALUE;
  return typeof value === 'number' ? formatNumber(value, locale) : formatMoney(value, locale);
}
const amount = (value: Money | number | null) =>
  value === null ? 0 : typeof value === 'number' ? value : value.amountMinor;
/** Nothing now and nothing before: there is nothing to explain. */
export const isEmpty = (number: { value: Money | number | null; previous: Money | number | null }) =>
  amount(number.value) === 0 && amount(number.previous) === 0;

const OPPOSITE: Readonly<Record<Meaning, Meaning>> = {
  better: 'worse',
  worse: 'better',
  neutral: 'neutral',
};
/** The difference with the period before, in words; null when there is nothing to compare with. */
export function changeView(
  change: number | null,
  rise: Meaning,
  locale: string,
): { text: string; meaning: Meaning } | null {
  if (change === null) return null;
  if (change === 0) return { text: 'No change', meaning: 'neutral' };
  const meaning = change > 0 ? rise : OPPOSITE[rise];
  return {
    text: `${formatRate(Math.abs(change), locale, 1)} ${change > 0 ? 'higher' : 'lower'}${meaning === 'neutral' ? '' : ` (${meaning})`}`,
    meaning,
  };
}

// ---- Days -------------------------------------------------------------------------------------------------------

export const PERIODS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'custom', label: 'Choose days' },
] as const;
export type PeriodChoice = (typeof PERIODS)[number]['value'];

const DAY_MS = 86_400_000;
/** The last days where the business is, today included. */
export function lastDays(count: number, timezone: string, now: Date): Days {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const from = new Date(Date.parse(today) - (count - 1) * DAY_MS).toISOString().slice(0, 10);
  return { from, to: today };
}

/** Why these days cannot be shown, as the server would refuse them; null when they can. */
export function daysProblem({ from, to }: Days): string | null {
  if (from === '' || to === '') return 'Choose both days.';
  if (from > to) return 'Choose a last day that is not before the first one.';
  return (Date.parse(to) - Date.parse(from)) / DAY_MS >= MAIN_DASHBOARD_LIMITS.maxDays
    ? `Choose at most ${String(MAIN_DASHBOARD_LIMITS.maxDays)} days.`
    : null;
}

const day = (date: string, locale: string) =>
  formatCalendarDay(date, locale, { dateStyle: 'medium' }) ?? date;
export const daysText = ({ from, to }: Days, locale: string): string =>
  from === to ? day(from, locale) : `${day(from, locale)} to ${day(to, locale)}`;

// ---- Leads over time --------------------------------------------------------------------------------------------

export const totalOf = ({ values }: LeadsSeries): number => values.reduce((a, b) => a + b, 0);
/** The same scale for all charts beside each other, so that a tall column is a tall column everywhere. */
export const highestOf = (series: readonly LeadsSeries[]): number =>
  Math.max(0, ...series.flatMap(({ values }) => values));

// ---- Activity ---------------------------------------------------------------------------------------------------

/** `contact.lead_reply_sent` → "Contact: lead reply sent". Also for actions this screen has never heard of. */
export function activityText(action: string): string {
  const text = action.replaceAll('.', ': ').replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
