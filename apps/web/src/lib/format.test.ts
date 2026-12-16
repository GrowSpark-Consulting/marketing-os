import { describe, expect, it } from 'vitest';
import {
  formatCalendarDay,
  formatCredits,
  formatDateRange,
  formatPercent,
  NO_VALUE,
} from './format';

describe('formatCredits', () => {
  it('groups digits in the business locale', () => {
    expect(formatCredits(12500, 'en-US')).toBe('12,500');
    expect(formatCredits(1250000, 'en-IN')).toBe('12,50,000');
    expect(formatCredits(12500, 'de-DE')).toBe('12.500');
  });

  it('keeps one decimal so a small estimate is not shown as 0', () => {
    expect(formatCredits(0.4, 'en-US')).toBe('0.4');
    expect(formatCredits(12.46, 'en-US')).toBe('12.5');
    expect(formatCredits(0, 'en-US')).toBe('0');
  });

  it('shows a dash for a missing or non-finite value', () => {
    expect(formatCredits(Number.NaN, 'en-US')).toBe(NO_VALUE);
    expect(formatCredits(Number.POSITIVE_INFINITY, 'en-US')).toBe(NO_VALUE);
  });

  it('falls back instead of throwing on an invalid locale tag', () => {
    expect(() => formatCredits(1000, 'not a locale!')).not.toThrow();
  });
});

describe('formatPercent', () => {
  it('formats percent units in the business locale', () => {
    expect(formatPercent(0, 'en-US')).toBe('0%');
    expect(formatPercent(80, 'en-US')).toBe('80%');
    expect(formatPercent(100, 'en-US')).toBe('100%');
    expect(formatPercent(80, 'de-DE')).toBe('80 %');
  });

  it('rounds down, so 99.6% never reads as 100%', () => {
    expect(formatPercent(99.6, 'en-US')).toBe('99%');
    expect(formatPercent(79.9, 'en-US')).toBe('79%');
  });

  it('shows usage above 100% as it is', () => {
    expect(formatPercent(134.2, 'en-US')).toBe('134%');
  });

  it('shows a share between 0 and 1% as "<1%", never "0%"', () => {
    expect(formatPercent(0.3, 'en-US')).toBe('<1%');
  });

  it('shows a dash for a missing or non-finite value', () => {
    expect(formatPercent(Number.NaN, 'en-US')).toBe(NO_VALUE);
  });

  it('falls back instead of throwing on an invalid locale tag', () => {
    expect(() => formatPercent(50, 'not a locale!')).not.toThrow();
  });
});

describe('formatDateRange', () => {
  const india = { locale: 'en-IN', timezone: 'Asia/Kolkata' };

  it('shows the server period in the business timezone', () => {
    // 30 Nov 18:30 UTC is 1 Dec 00:00 in Kolkata.
    expect(formatDateRange('2026-11-30T18:30:00Z', '2026-12-31T18:29:59Z', india)).toBe(
      '1–31 Dec 2026',
    );
  });

  it('returns null for a missing, invalid or reversed period', () => {
    expect(formatDateRange(null, '2026-12-31T00:00:00Z', india)).toBeNull();
    expect(formatDateRange('2026-12-01T00:00:00Z', undefined, india)).toBeNull();
    expect(formatDateRange('not a date', '2026-12-31T00:00:00Z', india)).toBeNull();
    expect(formatDateRange('2026-12-31T00:00:00Z', '2026-12-01T00:00:00Z', india)).toBeNull();
  });

  it('does not throw on an unknown timezone', () => {
    expect(
      formatDateRange('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z', {
        locale: 'en-IN',
        timezone: 'Mars/Olympus',
      }),
    ).not.toBeNull();
  });
});

describe('formatCalendarDay', () => {
  it('formats a calendar day without shifting it by a timezone', () => {
    expect(formatCalendarDay('2026-12-01', 'en-IN')).toBe('1 Dec');
    expect(formatCalendarDay('2026-12-31', 'en-US')).toBe('Dec 31');
  });

  it('returns null for anything that is not a real calendar day', () => {
    expect(formatCalendarDay('2026-02-31', 'en-IN')).toBeNull();
    expect(formatCalendarDay('2026-12-01T00:00:00Z', 'en-IN')).toBeNull();
    expect(formatCalendarDay('', 'en-IN')).toBeNull();
  });
});
