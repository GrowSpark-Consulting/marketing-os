/**
 * Planned ad spend per calendar month (D27), as pure functions: what one budget may spend in each month
 * of the ad account's timezone, and whether all campaigns of an ad account together stay within its
 * monthly limit. The wizard (campaign-rules.ts), the checklist and the gateway (ad-guardrails.ts) use
 * the same sums, so they never disagree.
 */
import type { Money } from '@marketing-os/contracts';
import { zonedParts } from '@marketing-os/core';

const DAY_MS = 86_400_000;
/**
 * How far ahead months are compared. Without an end date every length of month comes round within a
 * year; the second year is for campaigns that start late.
 */
const MONTHS_AHEAD = 24;

export interface PlannedBudget {
  amountMinor: number;
  type: 'daily' | 'lifetime';
  start: Date;
  /** Null: no end. */
  end: Date | null;
  /** The ad account's: its months are the ones Meta bills. */
  timezone: string;
}

/** A calendar month as one number, so months can be compared and counted. */
type Month = number;
const monthOf = (year: number, month: number): Month => year * 12 + month - 1;
/** The month's first day, as a day number. */
const firstDay = (month: Month) => Date.UTC(Math.floor(month / 12), month % 12, 1) / DAY_MS;

/** `2027-01` */
const monthKey = (month: Month) =>
  `${String(Math.floor(month / 12))}-${String((month % 12) + 1).padStart(2, '0')}`;
/** `January 2027` */
const monthText = (month: Month) =>
  new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(firstDay(month) * DAY_MS),
  );

function dayOf(instant: Date, timezone: string): { day: number; month: Month } {
  const p = zonedParts(instant.getTime(), timezone);
  return { day: Date.UTC(p.year, p.month - 1, p.day) / DAY_MS, month: monthOf(p.year, p.month) };
}

/**
 * The most the budget may spend in `month`: a daily budget × its days in that month, a total budget
 * shared evenly over its days. The days at both ends count as whole days.
 */
function spendIn(budget: PlannedBudget, month: Month): number {
  const first = dayOf(budget.start, budget.timezone);
  if (budget.end === null && budget.type === 'lifetime') {
    // Not allowed (it needs an end): counted whole where it starts.
    return month === first.month ? budget.amountMinor : 0;
  }
  const last =
    budget.end === null
      ? Infinity
      : // An end at midnight is still the day before.
        Math.max(first.day, dayOf(new Date(budget.end.getTime() - 1), budget.timezone).day);
  const days = Math.min(last + 1, firstDay(month + 1)) - Math.max(first.day, firstDay(month));
  if (days <= 0) return 0;
  return budget.type === 'daily'
    ? budget.amountMinor * days
    : Math.ceil((budget.amountMinor * days) / (last - first.day + 1));
}

/** The most this budget may spend in any one month. */
export function mostSpentInAMonth(budget: PlannedBudget): number {
  const from = dayOf(budget.start, budget.timezone).month;
  let most = 0;
  for (let i = 0; i <= MONTHS_AHEAD; i += 1) most = Math.max(most, spendIn(budget, from + i));
  return most;
}

export interface MonthlyExcess {
  /** `2027-01` */
  month: string;
  monthText: string;
  plannedMinor: number;
  overMinor: number;
  /** True when other campaigns are part of `plannedMinor`. */
  withOthers: boolean;
}

/**
 * The month, from now on, in which `budget` and the ad account's other campaigns would pass the limit
 * most; null when they stay within it. Only months in which `budget` itself spends count.
 */
export function monthlyExcess(
  budget: PlannedBudget,
  others: readonly PlannedBudget[],
  limitMinor: number,
  now: Date,
): MonthlyExcess | null {
  const from = Math.max(
    dayOf(budget.start, budget.timezone).month,
    dayOf(now, budget.timezone).month,
  );
  let worst: MonthlyExcess | null = null;
  for (let month = from; month <= from + MONTHS_AHEAD; month += 1) {
    const own = spendIn(budget, month);
    if (own === 0) continue;
    const rest = others.reduce((sum, other) => sum + spendIn(other, month), 0);
    const overMinor = own + rest - limitMinor;
    if (overMinor > (worst?.overMinor ?? 0)) {
      worst = {
        month: monthKey(month),
        monthText: monthText(month),
        plannedMinor: own + rest,
        overMinor,
        withOthers: rest > 0,
      };
    }
  }
  return worst;
}

/** `₹500` in plain text, for messages. */
export function moneyText(money: Money): string {
  const format = (options: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat('en-IN', { style: 'currency', currency: money.currency, ...options });
  const digits = format({}).resolvedOptions().maximumFractionDigits ?? 2;
  const major = money.amountMinor / 10 ** digits;
  return format(Number.isInteger(major) ? { minimumFractionDigits: 0 } : {}).format(major);
}

/** "This would exceed your ₹50,000 monthly limit by ₹12,000 …" */
export function overLimitText(excess: MonthlyExcess, limit: Money): string {
  const text = (amountMinor: number) => moneyText({ amountMinor, currency: limit.currency });
  const planned = `${text(excess.plannedMinor)} in ${excess.monthText}`;
  return `This would exceed your ${text(limit.amountMinor)} monthly limit by ${text(excess.overMinor)}: up to ${planned}${excess.withOthers ? ', together with your other campaigns' : ''}.`;
}

export const LIMIT_NOT_SET_TEXT =
  'Set a monthly spend limit for this ad account first. An Owner or Admin can do this.';
