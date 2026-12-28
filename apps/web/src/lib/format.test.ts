import { describe, expect, it } from 'vitest';
import {
  dayStartUtc,
  formatCalendarDay,
  formatCredits,
  formatDateRange,
  formatDateTime,
  formatFileSize,
  formatMoney,
  formatPercent,
  moneyToInputText,
  nextDay,
  NO_VALUE,
  parseMoneyInput,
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

describe('formatMoney', () => {
  it('formats minor units in the currency, without float maths', () => {
    expect(formatMoney({ amountMinor: 150000, currency: 'INR' }, 'en-IN')).toBe('₹1,500.00');
    expect(formatMoney({ amountMinor: 123456789, currency: 'INR' }, 'en-IN')).toBe('₹12,34,567.89');
    expect(formatMoney({ amountMinor: 5, currency: 'USD' }, 'en-US')).toBe('$0.05');
    expect(formatMoney({ amountMinor: 500, currency: 'JPY' }, 'en-US')).toBe('¥500');
  });

  it('keeps precision above the float-safe range', () => {
    expect(formatMoney({ amountMinor: Number.MAX_SAFE_INTEGER, currency: 'USD' }, 'en-US')).toBe(
      '$90,071,992,547,409.91',
    );
  });

  it('shows a dash for a non-integer amount or unknown currency', () => {
    expect(formatMoney({ amountMinor: 1.5, currency: 'INR' }, 'en-IN')).toBe(NO_VALUE);
    expect(formatMoney({ amountMinor: 100, currency: 'NOPE' }, 'en-IN')).toBe(NO_VALUE);
  });
});

describe('parseMoneyInput', () => {
  it('turns typed major units into integer minor units', () => {
    expect(parseMoneyInput('1500', 'INR')).toEqual({ ok: true, amountMinor: 150000 });
    expect(parseMoneyInput(' 1,500.5 ', 'INR')).toEqual({ ok: true, amountMinor: 150050 });
    expect(parseMoneyInput('0.07', 'USD')).toEqual({ ok: true, amountMinor: 7 });
    expect(parseMoneyInput('500', 'JPY')).toEqual({ ok: true, amountMinor: 500 });
  });

  it('refuses more decimals than the currency has, negatives and text', () => {
    expect(parseMoneyInput('1.234', 'INR').ok).toBe(false);
    expect(parseMoneyInput('5.5', 'JPY').ok).toBe(false);
    expect(parseMoneyInput('-10', 'INR').ok).toBe(false);
    expect(parseMoneyInput('ten', 'INR').ok).toBe(false);
    expect(parseMoneyInput('', 'INR').ok).toBe(false);
  });
});

describe('moneyToInputText', () => {
  it('round-trips with parseMoneyInput', () => {
    expect(moneyToInputText({ amountMinor: 150000, currency: 'INR' })).toBe('1500.00');
    expect(moneyToInputText({ amountMinor: 7, currency: 'USD' })).toBe('0.07');
    expect(moneyToInputText({ amountMinor: 500, currency: 'JPY' })).toBe('500');
    expect(
      parseMoneyInput(moneyToInputText({ amountMinor: 2500050, currency: 'INR' }), 'INR'),
    ).toEqual({ ok: true, amountMinor: 2500050 });
  });
});

describe('formatFileSize', () => {
  it('uses bytes, KB or MB in the locale', () => {
    expect(formatFileSize(512, 'en-IN')).toBe('512 bytes');
    expect(formatFileSize(1536, 'en-IN')).toBe('1.5 kB');
    expect(formatFileSize(10 * 1024 * 1024, 'en-IN')).toBe('10 MB');
    expect(formatFileSize(2_621_440, 'de-DE')).toBe('2,5 MB');
  });

  it('shows a dash for a negative or non-finite size', () => {
    expect(formatFileSize(-1, 'en-IN')).toBe(NO_VALUE);
    expect(formatFileSize(Number.NaN, 'en-IN')).toBe(NO_VALUE);
  });
});

describe('formatDateTime', () => {
  it('shows the date and time in the business timezone', () => {
    const business = { locale: 'en-IN', timezone: 'Asia/Kolkata' };
    // 18:30 UTC is midnight the next day in India.
    const text = formatDateTime('2026-12-16T18:30:00Z', business);
    expect(text).toContain('17 Dec 2026');
    expect(text).toMatch(/12:00\s?am/i);
  });

  it('shows a dash for a timestamp that is not a date', () => {
    expect(formatDateTime('not a date', { locale: 'en-IN', timezone: 'Asia/Kolkata' })).toBe(
      NO_VALUE,
    );
  });
});

describe('days as the API’s from and to', () => {
  it('gives the UTC moment a day starts in the business timezone', () => {
    expect(dayStartUtc('2026-12-28', 'Asia/Kolkata')).toBe('2026-12-27T18:30:00.000Z');
    expect(dayStartUtc('2026-12-28', 'America/New_York')).toBe('2026-12-28T05:00:00.000Z');
    // The day the clocks change: midnight is still on winter time.
    expect(dayStartUtc('2026-03-29', 'Europe/London')).toBe('2026-03-29T00:00:00.000Z');
    expect(dayStartUtc('2026-03-30', 'Europe/London')).toBe('2026-03-29T23:00:00.000Z');
  });

  it('gives null for a day or timezone that does not exist', () => {
    expect(dayStartUtc('', 'Asia/Kolkata')).toBeNull();
    expect(dayStartUtc('2026-02-31', 'Asia/Kolkata')).toBeNull();
    expect(dayStartUtc('2026-12-28', 'Mars/Base')).toBeNull();
    // A date field lets people type a year of more than four digits.
    expect(nextDay('20266-01-01')).toBeNull();
  });

  it('knows the next day', () => {
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(nextDay('2028-02-28')).toBe('2028-02-29');
  });
});
