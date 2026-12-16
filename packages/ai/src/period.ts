/**
 * The allowance month in the business's timezone (CLAUDE.md rule 15; default Asia/Kolkata): it starts
 * at local midnight on the 1st. Returned as UTC instants. Uses Intl only (no date library).
 */

interface LocalParts {
  year: number;
  month: number;
  day: number;
}

function partsOf(instant: number, timeZone: string): LocalParts & { offsetMs: number } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const get = (type: string) =>
    Number(formatter.formatToParts(instant).find((p) => p.type === type)?.value ?? NaN);
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const asUtc = Date.UTC(year, month - 1, day, get('hour'), get('minute'), get('second'));
  const offsetMs = asUtc - Math.floor(instant / 1000) * 1000;
  return { year, month, day, offsetMs };
}

/** The UTC instant of local midnight on a calendar day in `timeZone`. */
export function zonedMidnight(year: number, month: number, day: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day);
  const first = guess - partsOf(guess, timeZone).offsetMs;
  const second = guess - partsOf(first, timeZone).offsetMs;
  return new Date(second);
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
