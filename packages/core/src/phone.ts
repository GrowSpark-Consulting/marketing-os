/**
 * Phone numbers to E.164 (+919840011111), for the website scan (day 9) and contacts (day 11). A
 * number without a country code is read in the business's country (ISO 3166-1 alpha-2, India by
 * default). Anything that is not a valid number for its country is refused (null), never guessed.
 *
 * Uses the `max` metadata (approved 19 Dec 2026): the package's default `min` metadata "only
 * validates phone number length" (libphonenumber-js 1.13 README), so `isValid()` would accept any
 * number of the right length, e.g. an Indian number starting with 1. `max` checks the digits too.
 */
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max';

export const DEFAULT_PHONE_COUNTRY = 'IN';

/** The E.164 form of `raw`, or null when it is not a valid phone number. */
export function normalizePhone(
  raw: string,
  country: string = DEFAULT_PHONE_COUNTRY,
): string | null {
  const text = raw.trim();
  if (text === '' || text.length > 40) return null;
  const region = country.toUpperCase();
  // Only an ISO 3166-1 alpha-2 code is passed on; anything else reads international numbers only.
  const options = /^[A-Z]{2}$/.test(region) ? { defaultCountry: region as CountryCode } : {};
  const parsed = parsePhoneNumberFromString(text, options);
  if (parsed === undefined || !parsed.isValid()) return null;
  return parsed.number;
}

/**
 * A WhatsApp click-to-chat number (wa.me/919840011111): digits in international form without the
 * plus sign. Returns E.164 or null.
 */
export function normalizeWhatsAppNumber(digits: string): string | null {
  const only = digits.replace(/\D/g, '');
  if (only.length < 7 || only.length > 15) return null;
  return normalizePhone(`+${only}`);
}
