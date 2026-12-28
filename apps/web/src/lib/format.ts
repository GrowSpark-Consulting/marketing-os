import { ROLES, roleRank, type Role } from '@marketing-os/contracts';

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: 'Everything, including connected accounts and deleting the business',
  admin: 'Approvals, team, settings and limits',
  editor: 'Create and edit drafts',
  viewer: 'See everything, change nothing',
};

/** Roles someone with `role` may give (D2: nobody grants a role above their own). */
export function grantableRoles(role: Role): Role[] {
  return ROLES.filter((candidate) => roleRank(candidate) <= roleRank(role));
}

/** Shown for a number that is missing or not finite, instead of "NaN" or "Infinity". */
export const NO_VALUE = '—';

function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(locale, options);
  } catch {
    // An unknown locale tag (business data): fall back to the default instead of crashing.
    return new Intl.NumberFormat(undefined, options);
  }
}

/**
 * AI credits in the business's locale, with grouping (12,500 or 12.500 or 12,500 en-IN style).
 * Credits are what users see; never tokens or our cost (V1 plan 9.8). Fractions are kept to one
 * decimal place, so a small estimate such as 0.4 credits does not show as 0.
 */
export function formatCredits(value: number, locale: string): string {
  if (!Number.isFinite(value)) return NO_VALUE;
  return numberFormat(locale, { maximumFractionDigits: 1 }).format(value);
}

/**
 * A percentage given in percent units (82.5 → "82%"), in the business's locale.
 *
 * Rounds down, so 99.6% of the allowance never reads as "100%" while the server still reports
 * the warning level; values above 100 are shown as they are (light and medium tasks keep running
 * past the allowance). A share above 0 but below 1% shows as "<1%", never "0%".
 */
export function formatPercent(percent: number, locale: string): string {
  if (!Number.isFinite(percent)) return NO_VALUE;
  const format = numberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 0,
    roundingMode: 'floor',
  });
  if (percent > 0 && percent < 1) return `<${format.format(0.01)}`;
  return format.format(percent / 100);
}

/** A plain number in the locale, with at most `digits` decimals (1.754 → "1.75"). */
export function formatNumber(value: number, locale: string, digits = 0): string {
  if (!Number.isFinite(value)) return NO_VALUE;
  return numberFormat(locale, { maximumFractionDigits: digits }).format(value);
}

/** A rate or a difference in percent units (1.25 → "1.25%"), rounded as usual; a share: formatPercent. */
export function formatRate(percent: number, locale: string, digits = 2): string {
  if (!Number.isFinite(percent)) return NO_VALUE;
  return numberFormat(locale, { style: 'percent', maximumFractionDigits: digits }).format(
    percent / 100,
  );
}

function isValidDate(date: Date): boolean {
  return !Number.isNaN(date.getTime());
}

function dateFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | undefined {
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    try {
      // Unknown locale or timezone (business data): keep the options that still work.
      return new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' });
    } catch {
      return undefined;
    }
  }
}

/**
 * A period between two server timestamps, in the business's timezone and locale
 * ("1–31 Dec 2026"). Returns null when either end is missing or not a valid date, so the caller
 * can leave the period out instead of showing "Invalid Date".
 */
export function formatDateRange(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
  business: { locale: string; timezone: string },
): string | null {
  if (!startIso || !endIso) return null;
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (!isValidDate(start) || !isValidDate(end) || end < start) return null;
  const format = dateFormat(business.locale, { dateStyle: 'medium', timeZone: business.timezone });
  return format ? format.formatRange(start, end) : null;
}

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A calendar day sent as "YYYY-MM-DD" ("12 Dec"). It is already a day in the business's
 * timezone, so it is formatted as a plain date and never shifted by a timezone. Returns null
 * for anything that is not a real calendar day.
 */
export function formatCalendarDay(
  day: string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' },
): string | null {
  const match = CALENDAR_DAY.exec(day);
  if (!match) return null;
  const date = new Date(`${day}T00:00:00Z`);
  // Rejects dates such as 2026-02-31, which Date would roll over into March.
  if (!isValidDate(date) || date.toISOString().slice(0, 10) !== day) return null;
  return dateFormat(locale, { ...options, timeZone: 'UTC' })?.format(date) ?? null;
}

/** A date in the business's timezone and locale (CLAUDE.md rule 15). */
export function formatDate(iso: string, business: { locale: string; timezone: string }): string {
  try {
    return new Intl.DateTimeFormat(business.locale, {
      dateStyle: 'medium',
      timeZone: business.timezone,
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString().slice(0, 10);
  }
}

/**
 * A moment (date and time) in the business's timezone and locale, for timelines and consent
 * records. Returns the NO_VALUE dash for a timestamp that is not a valid date.
 */
export function formatDateTime(
  iso: string,
  business: { locale: string; timezone: string },
): string {
  const date = new Date(iso);
  if (!isValidDate(date)) return NO_VALUE;
  const format = dateFormat(business.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: business.timezone,
  });
  return format ? format.format(date) : date.toISOString();
}

/**
 * The UTC moment of a wall-clock time in `timezone` ("2026-12-28T09:00", Asia/Kolkata →
 * "2026-12-28T03:30:00.000Z"). Null for a time or timezone that does not exist. Asked twice, because
 * the offset can change between the guess and the answer (DST).
 */
export function wallTimeToUtc(time: string, timezone: string): string | null {
  const wall = Date.parse(`${time}:00Z`);
  if (Number.isNaN(wall)) return null;
  let moment = wall;
  try {
    const clock = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    for (let i = 0; i < 2; i += 1) {
      const part = Object.fromEntries(clock.formatToParts(moment).map((p) => [p.type, p.value]));
      const shown = Date.parse(
        `${part.year ?? ''}-${part.month ?? ''}-${part.day ?? ''}T${part.hour ?? ''}:${part.minute ?? ''}:${part.second ?? ''}Z`,
      );
      moment += wall - shown;
    }
  } catch {
    return null;
  }
  return new Date(moment).toISOString();
}

/**
 * The UTC moment a calendar day starts in `timezone` ("2026-12-28", Asia/Kolkata →
 * "2026-12-27T18:30:00.000Z"), for the API's `from` / `to` filters. Null for a day or timezone that
 * does not exist.
 */
export function dayStartUtc(day: string, timezone: string): string | null {
  return formatCalendarDay(day, 'en') === null ? null : wallTimeToUtc(`${day}T00:00`, timezone);
}

/** The calendar day after `day` ("2026-12-31" → "2027-01-01"); null for a day that does not exist. */
export function nextDay(day: string): string | null {
  if (formatCalendarDay(day, 'en') === null) return null;
  return new Date(Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Money as the API sends it: integer minor units plus an ISO 4217 code (CLAUDE.md rule 16). */
export type Money = { amountMinor: number; currency: string };

/** Decimal places of a currency (INR 2, JPY 0), or undefined for an unknown code. */
export function currencyDigits(currency: string): number | undefined {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits;
  } catch {
    return undefined;
  }
}

/** Minor units as an exact decimal string ("150000", 2 → "1500.00"), never through a float. */
function minorToDecimal(amountMinor: number, digits: number): string {
  const sign = amountMinor < 0 ? '-' : '';
  const units = BigInt(Math.abs(amountMinor))
    .toString()
    .padStart(digits + 1, '0');
  if (digits === 0) return sign + units;
  return `${sign}${units.slice(0, -digits)}.${units.slice(-digits)}`;
}

/** Money in the business locale (150000 INR → "₹1,500.00"). A dash for bad data. */
export function formatMoney(money: Money, locale: string): string {
  const digits = currencyDigits(money.currency);
  if (digits === undefined || !Number.isSafeInteger(money.amountMinor)) return NO_VALUE;
  const decimal = minorToDecimal(money.amountMinor, digits);
  // Intl formats a decimal string exactly (no float rounding); the cast is the typed overload
  // TypeScript's lib does not list yet (Intl.NumberFormat v3, Node 24 and every current browser).
  return numberFormat(locale, { style: 'currency', currency: money.currency }).format(
    decimal as unknown as number,
  );
}

export type ParsedMoney =
  | { ok: true; amountMinor: number }
  | { ok: false; reason: 'empty' | 'invalid' | 'too_many_decimals' };

/**
 * A typed price in major units ("1,500.50") to integer minor units for the currency. Commas and
 * spaces are ignored; negatives, text and extra decimals are refused. String maths only, no floats.
 */
export function parseMoneyInput(text: string, currency: string): ParsedMoney {
  const cleaned = text.replace(/[\s,]/g, '');
  if (cleaned === '') return { ok: false, reason: 'empty' };
  const match = /^(\d+)(?:\.(\d*))?$/.exec(cleaned);
  const digits = currencyDigits(currency);
  if (!match || digits === undefined) return { ok: false, reason: 'invalid' };
  const whole = match[1] ?? '0';
  const fraction = match[2] ?? '';
  if (fraction.length > digits) return { ok: false, reason: 'too_many_decimals' };
  const amountMinor = Number(BigInt(whole + fraction.padEnd(digits, '0')));
  if (!Number.isSafeInteger(amountMinor)) return { ok: false, reason: 'invalid' };
  return { ok: true, amountMinor };
}

/** Money as plain text for an edit field (150000 INR → "1500.00"), the input parseMoneyInput reads. */
export function moneyToInputText(money: Money): string {
  const digits = currencyDigits(money.currency);
  if (digits === undefined || !Number.isSafeInteger(money.amountMinor)) return '';
  return minorToDecimal(money.amountMinor, digits);
}

/** A file size in the locale: "512 bytes", "1.5 kB", "10 MB" (1 kB = 1024 bytes, as file pickers show). */
export function formatFileSize(bytes: number, locale: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return NO_VALUE;
  const [unit, value] =
    bytes >= 1024 * 1024
      ? (['megabyte', bytes / (1024 * 1024)] as const)
      : bytes >= 1024
        ? (['kilobyte', bytes / 1024] as const)
        : (['byte', bytes] as const);
  return numberFormat(locale, {
    style: 'unit',
    unit,
    unitDisplay: unit === 'byte' ? 'long' : 'short',
    maximumFractionDigits: 1,
  }).format(value);
}
