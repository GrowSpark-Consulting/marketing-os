/**
 * The allowance month in the business's timezone (CLAUDE.md rule 15; default Asia/Kolkata): it starts
 * at local midnight on the 1st. Returned as UTC instants. Uses Intl only (no date library).
 */

import { zonedMidnight, zonedParts } from '@marketing-os/core';

export { zonedMidnight };

function partsOf(instant: number, timeZone: string) {
  return zonedParts(instant, timeZone);
}

export interface Period {
  start: Date;
  end: Date;
}

/** The month containing `now` in `timeZone`: [start, end). */
export function monthPeriod(now: Date, timeZone: string): Period {
  const { year, month } = partsOf(now.getTime(), timeZone);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return {
    start: zonedMidnight(year, month, 1, timeZone),
    end: zonedMidnight(nextYear, nextMonth, 1, timeZone),
  };
}

/** The local calendar date of an instant, `YYYY-MM-DD`. */
export function localDate(instant: Date, timeZone: string): string {
  const { year, month, day } = partsOf(instant.getTime(), timeZone);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Every local date from the period start up to and including `now`'s date. */
export function daysSoFar(period: Period, now: Date, timeZone: string): string[] {
  const { year, month } = partsOf(period.start.getTime() + 12 * 3_600_000, timeZone);
  const today =
    now.getTime() >= period.end.getTime() ? undefined : partsOf(now.getTime(), timeZone);
  const lastDay = today === undefined ? new Date(Date.UTC(year, month, 0)).getUTCDate() : today.day;
  const days: string[] = [];
  for (let day = 1; day <= lastDay; day += 1) {
    days.push(
      `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    );
  }
  return days;
}
