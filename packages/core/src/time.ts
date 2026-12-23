/**
 * Calendar time in a business's timezone (CLAUDE.md rule 15; default Asia/Kolkata). Instants are UTC
 * `Date`s; these helpers read or build local calendar values with Intl only (no date library).
 * Moved from packages/ai (period.ts re-exports zonedMidnight) on day 12, so contacts filters and the
 * import/export jobs share them.
 */

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** Local time minus UTC, in milliseconds. */
  offsetMs: number;
}

/** The local calendar parts of an instant in `timeZone`. */
export function zonedParts(instant: number, timeZone: string): LocalParts {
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
  const parts = formatter.formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? NaN);
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour');
  const minute = get('minute');
  const second = get('second');
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const offsetMs = asUtc - Math.floor(instant / 1000) * 1000;
  return { year, month, day, hour, minute, second, offsetMs };
}

/** The UTC instant of local midnight on a calendar day in `timeZone`. */
export function zonedMidnight(year: number, month: number, day: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day);
  const first = guess - zonedParts(guess, timeZone).offsetMs;
  const second = guess - zonedParts(first, timeZone).offsetMs;
  return new Date(second);
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0');

/** `YYYY-MM-DD HH:mm` in `timeZone` (Excel reads it as a date and time). */
export function localDateTime(instant: Date, timeZone: string): string {
  const p = zonedParts(instant.getTime(), timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `19 Dec 2026` in `timeZone`. */
export function localDayLabel(instant: Date, timeZone: string): string {
  const p = zonedParts(instant.getTime(), timeZone);
  return `${String(p.day)} ${MONTHS[p.month - 1] ?? ''} ${String(p.year)}`;
}
