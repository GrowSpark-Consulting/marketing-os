/**
 * Found items read from the website by pattern, never by AI (Week 2 plan day 9; D17): the site's
 * own address, social links, privacy policy page, phone, WhatsApp number and email from the page
 * links, tracking and platform from the page code, and brand hints (logo, theme colour, fonts). Each value is checked
 * with the Brain contract; phone numbers are normalised to E.164 in the business's country.
 */
import type { FoundCandidate } from '@marketing-os/ai';
import {
  BRAIN_FIELD_VALUE_SCHEMAS,
  BRAIN_FIELDS,
  type BrainFieldKey,
  type FoundItemGroupId,
} from '@marketing-os/contracts';
import { normalizePhone, normalizeWhatsAppNumber } from '@marketing-os/core';
import type { SiteFacts } from '@marketing-os/core/fetch';

const LABELS = new Map(BRAIN_FIELDS.map((field) => [field.key, field.label]));

function candidate(
  key: BrainFieldKey,
  group: FoundItemGroupId,
  raw: unknown,
  confidence: 'high' | 'low',
): FoundCandidate | undefined {
  const value = BRAIN_FIELD_VALUE_SCHEMAS[key].safeParse(raw);
  if (!value.success) return undefined;
  return {
    group,
    target: { type: 'field', key },
    label: LABELS.get(key) ?? key,
    value: value.data,
    confidence,
  };
}

/** `#1A73E8` or `#abc` → `#1a73e8`; anything else → undefined. */
export function hexColour(value: string | null): string | undefined {
  if (value === null) return undefined;
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  return short === null
    ? undefined
    : `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
}

function first<T>(values: readonly string[], read: (value: string) => T | null | undefined) {
  for (const value of values) {
    const read1 = read(value);
    if (read1 !== null && read1 !== undefined) return read1;
  }
  return undefined;
}

/** The found items a site's facts give. `country` is the business's (ISO 3166-1 alpha-2). */
export function foundItemsFromFacts(
  facts: SiteFacts,
  siteUrl: string,
  country: string,
): FoundCandidate[] {
  const items: (FoundCandidate | undefined)[] = [
    candidate('links.website', 'social', siteUrl, 'high'),
    candidate('links.facebook', 'social', facts.social.facebook, 'high'),
    candidate('links.instagram', 'social', facts.social.instagram, 'high'),
    candidate('links.linkedin', 'social', facts.social.linkedin, 'high'),
    candidate('links.youtube', 'social', facts.social.youtube, 'high'),
    candidate('links.x', 'social', facts.social.x, 'high'),
    candidate('links.privacyPolicy', 'social', facts.privacyPolicyUrl ?? undefined, 'high'),
    candidate(
      'contact.phone',
      'contact',
      first(facts.phones, (phone) => normalizePhone(phone, country)),
      'high',
    ),
    candidate(
      'contact.whatsapp',
      'contact',
      first(facts.whatsappNumbers, (digits) => normalizeWhatsAppNumber(digits)),
      'high',
    ),
    candidate(
      'contact.email',
      'contact',
      first(facts.emails, (email) => {
        const parsed = BRAIN_FIELD_VALUE_SCHEMAS['contact.email'].safeParse(email);
        return parsed.success ? parsed.data : undefined;
      }),
      'high',
    ),
    candidate('brand.logoUrl', 'business', facts.logoUrl ?? undefined, 'low'),
    candidate(
      'brand.colors',
      'business',
      hexColour(facts.themeColor) === undefined ? undefined : [hexColour(facts.themeColor)],
      'low',
    ),
    candidate(
      'brand.fonts',
      'business',
      facts.fonts.length === 0 ? undefined : facts.fonts.slice(0, 3),
      'low',
    ),
    candidate('website.platform', 'website', facts.platform, 'high'),
    candidate('website.metaPixel', 'website', facts.metaPixel, 'high'),
    candidate('website.googleAnalytics4', 'website', facts.googleAnalytics4, 'high'),
    candidate('website.whatsappButton', 'website', facts.whatsappButton, 'high'),
  ];
  return items.filter((item): item is FoundCandidate => item !== undefined);
}
