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

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * The UTC instant of a wall-clock time `YYYY-MM-DDTHH:mm` in `timeZone` (day 17: campaign dates). A
 * time that a clock change skips becomes the same time an hour on; one that happens twice, the first.
 */
export function zonedInstant(local: string, timeZone: string): Date {
  const match = LOCAL_DATE_TIME.exec(local);
  if (match === null) throw new RangeError('expected YYYY-MM-DDTHH:mm');
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0] = match.slice(1).map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  // The two offsets around the moment differ only near a clock change.
  const candidates = [-1, 1].map(
    (side) => guess - zonedParts(guess + side * 86_400_000, timeZone).offsetMs,
  );
  const exact = candidates.filter((at) => at + zonedParts(at, timeZone).offsetMs === guess);
  return new Date(exact.length > 0 ? Math.min(...exact) : Math.max(...candidates));
}

/** True when this server knows the IANA timezone name. */
export function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0');

/** `YYYY-MM-DD HH:mm` in `timeZone` (Excel reads it as a date and time). */
export function localDateTime(instant: Date, timeZone: string): string {
  const p = zonedParts(instant.getTime(), timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** `YYYY-MM-DD`, the calendar day of an instant in `timeZone`. */
export function localDay(instant: Date, timeZone: string): string {
  return localDateTime(instant, timeZone).slice(0, 10);
}

/** The instant a calendar day `YYYY-MM-DD` starts in `timeZone`; `plusDays` counts calendar days on. */
export function zonedDayStart(day: string, timeZone: string, plusDays = 0): Date {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  // Date.UTC carries a day past the end of the month over.
  const at = new Date(Date.UTC(year, month - 1, date + plusDays));
  return zonedMidnight(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), timeZone);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `19 Dec 2026` in `timeZone`. */
export function localDayLabel(instant: Date, timeZone: string): string {
  const p = zonedParts(instant.getTime(), timeZone);
  return `${String(p.day)} ${MONTHS[p.month - 1] ?? ''} ${String(p.year)}`;
}
