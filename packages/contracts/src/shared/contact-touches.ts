/**
 * Where a contact came from: acquisition touches (V1 plan 3.6; D34). Every time a person reaches the business, or
 * is added to it, one touch is stored, in the same shape for every source. A contact keeps its first and its last
 * touch; a customer's value counts for both (the Week 8 dashboard).
 *
 * - On the contact (`firstTouch`, `lastTouch` of contactSchema), and in the timeline as `data.touch` of the entry
 *   its source writes (`ad_lead.received`, `form.submitted`, `contact.imported`, `channel.received`, and
 *   `contact.created` for a contact added by hand).
 * - An import is a touch with source `import`; it is never a lead (D24).
 */
import { z } from 'zod';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

export const TOUCH_SOURCES = [
  'meta_lead_ad',
  'website_form',
  'import',
  'whatsapp',
  'email',
  'manual',
] as const;
export const touchSourceSchema = z.enum(TOUCH_SOURCES);
export type TouchSource = z.infer<typeof touchSourceSchema>;

/** The `utm_*` tags of the address that brought the person, as text; only those that were there. */
export const touchUtmSchema = z.strictObject({
  source: z.string().max(200).optional(),
  medium: z.string().max(200).optional(),
  campaign: z.string().max(200).optional(),
  content: z.string().max(200).optional(),
  term: z.string().max(200).optional(),
});
export type TouchUtm = z.infer<typeof touchUtmSchema>;

export const contactTouchSchema = z.strictObject({
  id: uuid,
  source: touchSourceSchema,
  occurredAt: isoDate,
  /** This business's own campaign and ad (…/campaigns/{campaignId}); null when not ours or not known. */
  campaignId: uuid.nullable(),
  adId: uuid.nullable(),
  /** Meta's own IDs, also for a campaign made outside Marketing OS. */
  metaCampaignId: z.string().nullable(),
  metaAdsetId: z.string().nullable(),
  metaAdId: z.string().nullable(),
  utm: touchUtmSchema,
});
export type ContactTouch = z.infer<typeof contactTouchSchema>;
