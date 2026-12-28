/**
 * Planned ad spend per calendar month (D27), as pure functions: what one budget may spend in each month
 * of the ad account's timezone, and whether all campaigns of an ad account together stay within its
 * monthly limit. The wizard (campaign-rules.ts), the checklist and the gateway (ad-guardrails.ts) use
 * the same sums, so they never disagree. In the month that runs, what was spent (Meta's numbers, day 20,
 * D30) takes the place of the plan for the days that are over.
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

/** What the ad account spent in the running month, campaigns made in Ads Manager included. */
export interface ActualSpend {
  /** The last day Meta's numbers cover, `2027-01-14`, in the ad account's timezone. */
  day: string;
  /** From the first of the month up to the day before. */
  beforeMinor: number;
  /** On that day, which may not be over. */
  onDayMinor: number;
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
 * shared evenly over its days. The days at both ends count as whole days. `from` and `to`: only these days.
 */
function spendIn(budget: PlannedBudget, month: Month, from = -Infinity, to = Infinity): number {
  const first = dayOf(budget.start, budget.timezone);
  if (budget.end === null && budget.type === 'lifetime') {
    // Not allowed (it needs an end): counted whole where it starts.
    return month === first.month && first.day >= from && first.day <= to ? budget.amountMinor : 0;
  }
  const last =
    budget.end === null
      ? Infinity
      : // An end at midnight is still the day before.
        Math.max(first.day, dayOf(new Date(budget.end.getTime() - 1), budget.timezone).day);
  const days =
    Math.min(last + 1, firstDay(month + 1), to + 1) - Math.max(first.day, firstDay(month), from);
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
  /** Spent already, plus what is still planned. */
  plannedMinor: number;
  /** Of it, spent already. */
  spentMinor: number;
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
  /** Null: no numbers for this month yet, so the plan counts from its first day. */
  actual: ActualSpend | null = null,
): MonthlyExcess | null {
  const thisMonth = dayOf(now, budget.timezone).month;
  const from = Math.max(dayOf(budget.start, budget.timezone).month, thisMonth);
  /** Spent and planned by these campaigns together. */
  function total(month: Month): { all: number; spent: number } {
    const planned = (first?: number, last?: number) =>
      [budget, ...others].reduce((sum, b) => sum + spendIn(b, month, first, last), 0);
    if (actual === null || month !== thisMonth) return { all: planned(), spent: 0 };
    const today = Date.parse(actual.day) / DAY_MS;
    return {
      all:
        actual.beforeMinor +
        Math.max(actual.onDayMinor, planned(today, today)) +
        planned(today + 1),
      spent: actual.beforeMinor + actual.onDayMinor,
    };
  }
  let worst: MonthlyExcess | null = null;
  for (let month = from; month <= from + MONTHS_AHEAD; month += 1) {
    const own = spendIn(budget, month);
    if (own === 0) continue;
    const { all, spent } = total(month);
    const overMinor = all - limitMinor;
    if (overMinor > (worst?.overMinor ?? 0)) {
      worst = {
        month: monthKey(month),
        monthText: monthText(month),
        plannedMinor: all,
        spentMinor: spent,
        overMinor,
        withOthers: others.some((other) => spendIn(other, month) > 0),
      };
    }
  }
  return worst;
}

/** True when the budget may spend something in the month that runs. */
export const spendsThisMonth = (budget: PlannedBudget, now: Date): boolean =>
  spendIn(budget, dayOf(now, budget.timezone).month) > 0;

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
  const spent = excess.spentMinor > 0 ? ` (${text(excess.spentMinor)} is already spent)` : '';
  return `This would exceed your ${text(limit.amountMinor)} monthly limit by ${text(excess.overMinor)}: up to ${planned}${spent}${excess.withOthers ? ', together with your other campaigns' : ''}.`;
}

export const limitUsedText = (spent: Money, limit: Money): string =>
  `This ad account has spent ${moneyText(spent)} of its ${moneyText(limit)} monthly limit, so nothing more can run this month.`;

export const LIMIT_NOT_SET_TEXT =
  'Set a monthly spend limit for this ad account first. An Owner or Admin can do this.';
