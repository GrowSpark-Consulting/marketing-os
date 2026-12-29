/**
 * A person's right to their data, and proof of consent (V1 plan 9.1, 9.6; week 5, D37). Owner and Admin only
 * (`contacts.export`).
 *
 * Base: /api/v1/businesses/{businessId}/contacts
 * GET  …/contacts/consent-audit               → consentAuditSchema    (the whole business)
 * POST …/contacts/{contactId}/export          → signedDownloadSchema  ("export my data": everything about one person)
 * POST …/contacts/{contactId}/consents/export → signedDownloadSchema  (the consent proof of one person)
 *
 * - Both files are CSV and ready at once (no job to wait for). The link works 15 minutes: open it straight away, and ask
 *   again for a new one. The file is deleted after an hour.
 * - "Export my data": the columns Section, Date, What, Details, with the contact's fields, consents with their proof, where
 *   they came from, leads and the whole timeline. It names no team member and no other contact.
 * - Consent proof: one line per record, oldest first: channel, status, time, source, exact wording, and IP address,
 *   page and browser where they were recorded.
 * - Each file is logged (contact.data_exported, contact.consent_exported), without personal data.
 *
 * Errors: 403, 404 (also a deleted contact: restore it first), 503 (file storage).
 */
import { z } from 'zod';
import { consentChannelSchema } from './contacts.js';

const count = z.int().nonnegative();
const isoDate = z.iso.datetime({ offset: false });

/** Where a consent was given: a form, an import, a Facebook lead ad, noted by hand, or said on the channel. */
export const CONSENT_AUDIT_SOURCES = [
  'form',
  'import',
  'ad_lead',
  'manual',
  'whatsapp',
  'email',
] as const;
export const consentAuditSourceSchema = z.enum(CONSENT_AUDIT_SOURCES);
export type ConsentAuditSource = z.infer<typeof consentAuditSourceSchema>;

/** Records, not people: somebody who agreed twice counts twice. */
const records = {
  channel: consentChannelSchema,
  source: consentAuditSourceSchema,
  granted: count,
  withdrawn: count,
};

export const consentAuditSchema = z.strictObject({
  generatedAt: isoDate,
  /** The business's timezone; months are counted in it. */
  timezone: z.string(),
  /** Everything below is about these: all contacts that are not deleted. */
  contacts: count,
  /** People, by their latest record. granted + withdrawn + none = contacts. */
  channels: z.array(
    z.strictObject({
      channel: consentChannelSchema,
      granted: count,
      withdrawn: count,
      none: count,
      /** May be messaged: granted, and there is a phone number (WhatsApp) or an email address. */
      reachable: count,
    }),
  ),
  /** One entry for every channel and source, also when zero. */
  bySource: z.array(z.strictObject(records)),
  /** Oldest month first; only what is not zero. */
  byMonth: z.array(z.strictObject({ month: z.string().regex(/^\d{4}-\d{2}$/), ...records })),
});
export type ConsentAudit = z.infer<typeof consentAuditSchema>;
