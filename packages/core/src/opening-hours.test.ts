import { WEEKDAYS, type OpeningHours } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { nextOpenMoment } from './opening-hours.js';

const INDIA = 'Asia/Kolkata';
const week = (
  times: Partial<Record<(typeof WEEKDAYS)[number], [string, string]>>,
): OpeningHours => ({
  days: WEEKDAYS.map((day) => {
    const open = times[day];
    return { day, closed: !open, opens: open?.[0] ?? null, closes: open?.[1] ?? null };
  }),
  note: null,
});
const next = (at: string, hours: OpeningHours, zone = INDIA) =>
  nextOpenMoment(new Date(at), hours, zone)?.toISOString() ?? null;

/** Monday to Saturday, 10:00 to 19:00. 2027-01-04 is a Monday; 10:00 in India is 04:30 UTC. */
const shop = week(Object.fromEntries(WEEKDAYS.slice(0, 6).map((day) => [day, ['10:00', '19:00']])));

describe('the next moment a business is open', () => {
  it('is now while it is open, from the opening minute until the closing minute', () => {
    expect(next('2027-01-04T04:30:00.000Z', shop)).toBe('2027-01-04T04:30:00.000Z');
    expect(next('2027-01-04T13:29:59.000Z', shop)).toBe('2027-01-04T13:29:59.000Z');
    expect(next('2027-01-04T13:30:00.000Z', shop)).toBe('2027-01-05T04:30:00.000Z');
  });
  it('is later the same day before opening, also when it is still the day before in UTC', () => {
    expect(next('2027-01-04T19:00:00.000Z', shop)).toBe('2027-01-05T04:30:00.000Z');
  });
  it('passes over closed days', () => {
    expect(next('2027-01-09T14:00:00.000Z', shop)).toBe('2027-01-11T04:30:00.000Z');
    const mondays = week({ mon: ['10:00', '11:00'] });
    expect(next('2027-01-04T05:30:00.000Z', mondays)).toBe('2027-01-11T04:30:00.000Z');
  });
  it('knows opening hours past midnight, and open all day', () => {
    const bar = week({ fri: ['18:00', '02:00'] });
    // Saturday 01:00 in India: still Friday's evening.
    expect(next('2027-01-08T19:30:00.000Z', bar)).toBe('2027-01-08T19:30:00.000Z');
    expect(next('2027-01-08T20:30:00.000Z', bar)).toBe('2027-01-15T12:30:00.000Z');
    const always = week({ mon: ['00:00', '00:00'] });
    expect(next('2027-01-04T18:29:00.000Z', always)).toBe('2027-01-04T18:29:00.000Z');
  });
  it('is in the timezone of the business, also when the clocks change', () => {
    const daily = week(Object.fromEntries(WEEKDAYS.map((day) => [day, ['09:00', '17:00']])));
    expect(next('2027-03-27T20:00:00.000Z', daily, 'Europe/London')).toBe(
      '2027-03-28T08:00:00.000Z',
    );
  });
  it('is never when every day is closed', () => {
    expect(next('2027-01-04T05:00:00.000Z', week({}))).toBeNull();
  });
});
