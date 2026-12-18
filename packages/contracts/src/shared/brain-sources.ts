/**
 * What the website scan and a brochure found, the confirm card, and the brochure upload (Week 2 plan
 * day 9; D17, D18, D20). Requested by Developer B (brain-ai-and-brochure.md §2–3,
 * onboarding-and-dashboard.md §"Website scan").
 *
 * The website scan's card lives under onboarding (onboarding.ts):
 *   GET  …/onboarding/scan             → websiteScanResultSchema
 *   POST …/onboarding/scan/confirm     confirmFoundItemsRequestSchema → confirmFoundItemsResultSchema
 *
 * A brochure has the same card on its own routes:
 * POST   /api/v1/businesses/{businessId}/brain/brochures  createBrochureRequestSchema → 201 createBrochureResponseSchema (Owner, Admin, Editor)
 * POST   /api/v1/businesses/{businessId}/brain/brochures/{brochureId}/complete      → 202 brochureSchema (Owner, Admin, Editor)
 * GET    /api/v1/businesses/{businessId}/brain/brochures/{brochureId}               → brochureSchema (any member)
 * GET    /api/v1/businesses/{businessId}/brain/brochures/{brochureId}/found-items   → foundItemsSchema (any member)
 * POST   /api/v1/businesses/{businessId}/brain/brochures/{brochureId}/confirm  confirmFoundItemsRequestSchema → confirmFoundItemsResultSchema (Owner, Admin, Editor)
 * DELETE /api/v1/businesses/{businessId}/brain/brochures/{brochureId}               → 204 (cancel or remove; the file is deleted) (Owner, Admin, Editor)
 *
 * Found items
 * - Nothing is saved before confirm. Confirm saves the items sent (ticked, with the edited value
 *   when changed) as accepted values, `source: ai`, and drops the rest. Items targeting a field are
 *   saved into that field; items targeting a service, offer or audience create an accepted item.
 * - `selected` is the default tick: true only for a high-confidence item whose field is empty.
 *   Low-confidence items ("please check") and items whose field already has an accepted value
 *   start unticked (D17). `currentValue` is that accepted value, shown beside the found one.
 * - Nothing is invented: a value the source does not show is not an item. Links, phone numbers
 *   and emails are read from the page by pattern, not by AI; tracking and platform are read from
 *   the page code.
 * - Confirm is idempotent with an Idempotency-Key (D15). A second confirm (other key) is 409
 *   `already_confirmed`.
 *
 * Brochure upload
 * 1. POST …/brochures with the file name, type and size: the server checks type and size
 *    (BROCHURE_FILE_TYPES), chooses the key and returns a SignedUpload (storage.ts).
 * 2. The browser PUTs the file to `upload.url`.
 * 3. POST …/brochures/{id}/complete: the server checks the file exists with the declared size and
 *    queues extraction (`status: extracting`, `jobId` to poll GET …/jobs/{jobId}, or poll the
 *    brochure). The worker checks the real file type from its first bytes, extracts the text
 *    (no AI) and then finds items with the `brain.extract` AI task (medium; no cost notice).
 * 4. `ready`: GET …/found-items and confirm, as for the website.
 * Every failure needs a new upload (failure reasons below). An upload never completed within an
 * hour is removed (`upload_expired`).
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import {
  BRAIN_FIELD_VALUE_SCHEMAS,
  brainFieldKeySchema,
  brainItemKindSchema,
  brainSchema,
  createBrainAudienceRequestSchema,
  createBrainOfferRequestSchema,
  createBrainServiceRequestSchema,
} from './brain.js';
import { BROCHURE_FILE_TYPES, signedUploadSchema, uploadRequestSchema } from './storage.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

// ---- Found items (the confirm card) ----------------------------------------------------------------

export const FOUND_ITEM_GROUP_IDS = [
  'business',
  'offerings',
  'contact',
  'social',
  'audience',
  'website',
] as const;
export const foundItemGroupIdSchema = z.enum(FOUND_ITEM_GROUP_IDS);

/** Card groups, in display order (V1 plan 3.8). Labels are data. */
export const FOUND_ITEM_GROUPS: readonly { id: FoundItemGroupId; label: string }[] = Object.freeze([
  { id: 'business', label: 'Your business' },
  { id: 'offerings', label: 'Services, products and offers' },
  { id: 'contact', label: 'Contact details and hours' },
  { id: 'social', label: 'Social links' },
  { id: 'audience', label: 'Customers, areas and languages' },
  { id: 'website', label: 'Your website' },
]);
export type FoundItemGroupId = z.infer<typeof foundItemGroupIdSchema>;

export const FOUND_ITEM_CONFIDENCES = ['high', 'low'] as const;

/** Where an item will be saved: one Brain field, or a new service, offer or audience. */
export const foundItemTargetSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('field'), key: brainFieldKeySchema }),
  z.strictObject({ type: z.literal('item'), kind: brainItemKindSchema }),
]);
export type FoundItemTarget = z.infer<typeof foundItemTargetSchema>;

/** The schema a found item's value (or the user's edit of it) must match. */
export function foundItemValueSchema(target: FoundItemTarget): z.ZodType {
  if (target.type === 'field') return BRAIN_FIELD_VALUE_SCHEMAS[target.key];
  switch (target.kind) {
    case 'service':
      return createBrainServiceRequestSchema;
    case 'offer':
      return createBrainOfferRequestSchema;
    case 'audience':
      return createBrainAudienceRequestSchema;
  }
}

export const foundItemSourceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('website'), url: z.url() }),
  z.strictObject({ type: z.literal('file'), fileName: z.string() }),
]);

export const foundItemSchema = z.strictObject({
  id: uuid,
  group: foundItemGroupIdSchema,
  target: foundItemTargetSchema,
  /** Short label for the card, e.g. "Phone" or "Service". */
  label: z.string(),
  /**
   * The found value, in the target's shape: for a field, BRAIN_FIELD_VALUE_SCHEMAS[key]; for an item,
   * the create body of that kind (createBrainServiceRequestSchema, …). Use foundItemValueSchema()
   * to validate an edit before sending it.
   */
  value: z.json(),
  confidence: z.enum(FOUND_ITEM_CONFIDENCES),
  source: foundItemSourceSchema,
  /** The field's accepted value now, when it has one (null for items and empty fields). */
  currentValue: z.json().nullable(),
  /** Default tick (see the header). */
  selected: z.boolean(),
});
export type FoundItem = z.infer<typeof foundItemSchema>;

export const foundItemGroupSchema = z.strictObject({
  id: foundItemGroupIdSchema,
  label: z.string(),
  /** Never empty: groups without items are left out. */
  items: z.array(foundItemSchema).min(1),
});

export const foundItemsSchema = z.strictObject({
  groups: z.array(foundItemGroupSchema),
  /** When the items were confirmed; null until then. */
  confirmedAt: isoDate.nullable(),
  confirmedBy: activityActorSchema.nullable(),
});
export type FoundItems = z.infer<typeof foundItemsSchema>;

/**
 * Only the ticked items. `value` only when the user edited it (validated against the target's
 * shape; errors point at ['items', index, 'value', …]). Unknown or repeated IDs are a 400.
 */
export const confirmFoundItemsRequestSchema = z
  .strictObject({
    items: z.array(z.strictObject({ id: uuid, value: z.json().optional() })).max(300),
  })
  .refine((body) => new Set(body.items.map((item) => item.id)).size === body.items.length, {
    error: 'Each item once',
    path: ['items'],
  });
export type ConfirmFoundItemsRequest = z.infer<typeof confirmFoundItemsRequestSchema>;

export const confirmFoundItemsResultSchema = z.strictObject({
  savedFields: z.int().nonnegative(),
  savedItems: z.int().nonnegative(),
  brain: brainSchema,
});
export type ConfirmFoundItemsResult = z.infer<typeof confirmFoundItemsResultSchema>;

// ---- Brochures ---------------------------------------------------------------------------------------

export const createBrochureRequestSchema = uploadRequestSchema(BROCHURE_FILE_TYPES);

export const BROCHURE_STATUSES = ['uploading', 'extracting', 'ready', 'failed'] as const;

/** Why a brochure failed. Each one needs a new upload. Plain words are the web app's. */
export const BROCHURE_FAILURE_REASONS = [
  /** The upload was never completed (more than an hour). */
  'upload_expired',
  /** Complete was called but the file is not there, or its size differs from the declared one. */
  'upload_missing',
  /** The file's real type (first bytes) is not PDF, DOCX or text. */
  'wrong_type',
  /** A scanned PDF: no text to read ("This PDF is a scan; upload a PDF with text or a DOCX"). */
  'no_text',
  'password_protected',
  /** Reading the file failed after retries. */
  'extraction_failed',
] as const;

export const brochureSchema = z.strictObject({
  id: uuid,
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.int().positive(),
  status: z.enum(BROCHURE_STATUSES),
  failureReason: z.enum(BROCHURE_FAILURE_REASONS).nullable(),
  /** The extraction job while extracting (GET …/jobs/{jobId}); null otherwise. */
  jobId: z.string().nullable(),
  /** Items found, once ready. */
  foundCount: z.int().nonnegative(),
  confirmedAt: isoDate.nullable(),
  createdAt: isoDate,
  finishedAt: isoDate.nullable(),
});
export type Brochure = z.infer<typeof brochureSchema>;

export const createBrochureResponseSchema = z.strictObject({
  brochure: brochureSchema,
  upload: signedUploadSchema,
});
export type CreateBrochureResponse = z.infer<typeof createBrochureResponseSchema>;

export const BROCHURE_CONFLICT_REASONS = [
  /** Complete on a brochure that is not `uploading`, or confirm before `ready`. */
  'invalid_state',
  'already_confirmed',
] as const;
