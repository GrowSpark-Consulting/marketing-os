import { describe, expect, it } from 'vitest';
import { daysSoFar, localDate, monthPeriod, zonedMidnight } from './period.js';

describe('the allowance month in the business timezone', () => {
  it('starts at local midnight on the 1st (Asia/Kolkata is UTC+5:30)', () => {
    const period = monthPeriod(new Date('2026-12-16T10:00:00Z'), 'Asia/Kolkata');
    expect(period.start.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(period.end.toISOString()).toBe('2026-12-31T18:30:00.000Z');
  });

  it('puts an instant just after local midnight on the 1st into the new month', () => {
    // 1 Jan 2027 00:10 in Kolkata is still 31 Dec in UTC.
    const period = monthPeriod(new Date('2026-12-31T18:40:00Z'), 'Asia/Kolkata');
    expect(period.start.toISOString()).toBe('2026-12-31T18:30:00.000Z');
    expect(period.end.toISOString()).toBe('2027-01-31T18:30:00.000Z');
  });

  it('handles daylight saving time (Europe/London in March)', () => {
    const period = monthPeriod(new Date('2027-03-31T12:00:00Z'), 'Europe/London');
    expect(period.start.toISOString()).toBe('2027-03-01T00:00:00.000Z');
    // 1 April is in summer time (UTC+1).
    expect(period.end.toISOString()).toBe('2027-03-31T23:00:00.000Z');
  });

  it('gives local dates and every day of the month so far', () => {
    expect(localDate(new Date('2026-12-15T19:00:00Z'), 'Asia/Kolkata')).toBe('2026-12-16');
    const now = new Date('2026-12-03T05:00:00Z');
    const period = monthPeriod(now, 'Asia/Kolkata');
    expect(daysSoFar(period, now, 'Asia/Kolkata')).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
    ]);
    expect(zonedMidnight(2026, 12, 1, 'UTC').toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
});
