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
