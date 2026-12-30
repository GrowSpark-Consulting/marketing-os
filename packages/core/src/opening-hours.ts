/** When a business is open, from its Brain (`contact.openingHours`), in its own timezone. */
import { WEEKDAYS, type OpeningHours } from '@marketing-os/contracts';
import { localDay, zonedInstant } from './time.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** `YYYY-MM-DD`, that many calendar days on. */
const dayAfter = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * `at` itself while the business is open; otherwise the moment it opens next. Null when it is never open: every day is
 * closed. A closing time at or before the opening time is on the next day (18:00 to 02:00; 00:00 to 00:00 is all day).
 */
export function nextOpenMoment(at: Date, hours: OpeningHours, timeZone: string): Date | null {
  const today = localDay(at, timeZone);
  // From yesterday, which may still be open past midnight, to the same weekday next week.
  for (let ahead = -1; ahead <= 7; ahead += 1) {
    const day = dayAfter(today, ahead);
    // Sunday is 0 in JavaScript and last in WEEKDAYS.
    const weekday = WEEKDAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7];
    const entry = hours.days.find((d) => d.day === weekday);
    if (entry === undefined || entry.opens === null || entry.closes === null) continue;
    const opens = zonedInstant(`${day}T${entry.opens}`, timeZone);
    const closingDay = entry.closes <= entry.opens ? dayAfter(day, 1) : day;
    if (at >= zonedInstant(`${closingDay}T${entry.closes}`, timeZone)) continue;
    return at >= opens ? at : opens;
  }
  return null;
}
