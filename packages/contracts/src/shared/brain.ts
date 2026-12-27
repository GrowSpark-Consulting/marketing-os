/**
 * Business Brain (Week 2 plan day 8, Write with AI day 9; D17). Requested by Developer B
 * (apps/web/docs/contract-requests/brain.md and brain-ai-and-brochure.md §1).
 *
 * GET    /api/v1/businesses/{businessId}/brain                          → brainSchema            (any member)
 * PATCH  /api/v1/businesses/{businessId}/brain   updateBrainRequestSchema → brainSchema          (Owner, Admin, Editor)
 * GET    /api/v1/businesses/{businessId}/brain/completeness             → brainCompletenessSchema (any member)
 * POST   /api/v1/businesses/{businessId}/brain/drafts/accept  brainDraftDecisionRequestSchema → brainDraftDecisionResultSchema (Owner, Admin, Editor)
 * POST   /api/v1/businesses/{businessId}/brain/drafts/reject  brainDraftDecisionRequestSchema → brainDraftDecisionResultSchema (Owner, Admin, Editor)
 * POST   /api/v1/businesses/{businessId}/brain/fields/{fieldKey}/write  brainWriteRequestSchema → 202 brainWriteResponseSchema (Owner, Admin, Editor)
 *
 * Services, offers and audiences ({kind} = services | offers | audiences):
 * GET    …/brain/{kind}            ?cursor&limit&status → brainServiceListSchema | …       (any member)
 * POST   …/brain/{kind}            create…RequestSchema → 201 item                        (Owner, Admin, Editor)
 * PATCH  …/brain/{kind}/{itemId}   update…RequestSchema → item                            (Owner, Admin, Editor)
 * DELETE …/brain/{kind}/{itemId}                        → 204 (soft delete)               (Owner, Admin, Editor)
 * POST   …/brain/{kind}/{itemId}/restore                → item (within 30 days)           (Owner, Admin, Editor)
 *
 * Fields
 * - Every field has an accepted `value` and, separately, at most one pending AI `draft`. A draft
 *   never replaces the accepted value until someone accepts it. Modules only read accepted values;
 *   drafts are never embedded into search memory.
 * - A field is addressed by its key `section.name` (BRAIN_FIELDS), in bodies and in the path.
 * - A hand edit (PATCH) saves the value as accepted with `source: person` and discards the field's
 *   pending draft (the draft was written for the old value).
 * - Concurrency: last write wins per field (PATCH sends only changed fields). Drafts are decided by
 *   their ID, so a draft replaced in the meantime is never accepted unseen (409 `draft_superseded`).
 * - Read-only fields (`website.*`) come from the website scan, "checked without AI": PATCH refuses
 *   them (400, issue code `field_read_only`).
 * - `schemaVersion` is returned with the Brain. A client that does not know the version shows the
 *   Brain read-only and asks the user to reload.
 *
 * Items (services, offers, audiences)
 * - Each item is `accepted` or `draft` as a whole. AI-drafted items arrive as `draft`; a hand edit
 *   (PATCH) of a draft item saves it as accepted with `source: person`.
 * - Lists are cursor-paginated, oldest first (the order they were added). Limits: ITEM_LIMITS.
 *
 * Write with AI (day 9)
 * - Only on fields with `aiWritable: true` (text that AI may write; never names, links, phone
 *   numbers, emails, testimonials, brand assets or scanned fields).
 * - Queues a light, high-priority AI task `brain.write` and returns `{ jobId }`. Poll
 *   GET …/jobs/{jobId}: when `completed`, `draft` carries the new draft for the field (also visible
 *   on GET …/brain). `completed` with `draft: null` means the AI had too little to go on (show "Add
 *   more about your business first").
 * - One AI write per field at a time: a second request while one is queued or running is 409
 *   `ai_write_in_progress` with that `jobId`. A finished write replaces the field's pending draft.
 * - The usual AI errors apply (402, 428, 429 `ai_user_rate_limit`, 503 `ai_paused`; see ai.ts).
 *
 * Every change writes an activity entry (`brain.*` actions). Accept and reject write one entry per
 * field or item. Another business's Brain, item or draft is 404 (CLAUDE.md rule 4).
 *
 * Idempotency-Key (D15) is accepted on: POST …/brain/{kind}, POST …/drafts/accept and /reject, and
 * POST …/fields/{fieldKey}/write. Accepting a draft that is already accepted (or rejecting one already
 * rejected) succeeds and changes nothing.
 *
 * Errors: 400 VALIDATION_ERROR (`details.issues[].path` names the field, e.g. ['fields',
 * 'profile.tagline'] or ['price', 'amountMinor']), 401, 403 FORBIDDEN (Viewer), 404 NOT_FOUND,
 * 409 CONFLICT (`details.reason` in BRAIN_CONFLICT_REASONS), 503 SERVICE_UNAVAILABLE.
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { calendarDateSchema, moneySchema } from './money.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

/** The Brain's data layout version. Bumped (with a migration) when a field changes shape. */
export const BRAIN_SCHEMA_VERSION = 1;

export const BRAIN_CONFLICT_REASONS = [
  /** The draft was replaced by a newer one (or the field was edited by hand) since it was shown. */
  'draft_superseded',
  /** An AI write for this field is already queued or running; `details.jobId` is that job. */
  'ai_write_in_progress',
  /** The business has the most services, offers or audiences allowed (ITEM_LIMITS). */
  'limit_reached',
  /** Restore after the 30-day undo window. */
  'restore_window_passed',
] as const;
export const brainConflictReasonSchema = z.enum(BRAIN_CONFLICT_REASONS);

// ---- Choice lists (data: labels may change without code; values never change) --------------------

export interface ChoiceOption {
  readonly value: string;
  readonly label: string;
}

function options<const T extends readonly ChoiceOption[]>(list: T): T {
  return Object.freeze(list);
}
function values<T extends readonly ChoiceOption[]>(
  list: T,
): [T[number]['value'], ...T[number]['value'][]] {
  return list.map((option) => option.value) as [T[number]['value'], ...T[number]['value'][]];
}

/** Draft wording, Raja to confirm (D18). */
export const INDUSTRY_OPTIONS = options([
  { value: 'clinic_health', label: 'Clinic or health care' },
  { value: 'education', label: 'Education or coaching' },
  { value: 'real_estate', label: 'Real estate' },
  { value: 'restaurant_food', label: 'Restaurant or food' },
  { value: 'retail_shop', label: 'Shop or retail' },
  { value: 'beauty_wellness', label: 'Salon, spa or fitness' },
  { value: 'home_services', label: 'Home services' },
  { value: 'professional_services', label: 'Professional services' },
  { value: 'travel_hospitality', label: 'Travel or hotel' },
  { value: 'automotive', label: 'Automotive' },
  { value: 'manufacturing_b2b', label: 'Manufacturing or B2B' },
  { value: 'ecommerce', label: 'Online store' },
  { value: 'other', label: 'Something else' },
] as const);

export const GOAL_OPTIONS = options([
  { value: 'more_leads', label: 'More enquiries (leads)' },
  { value: 'more_calls', label: 'More calls and WhatsApp messages' },
  { value: 'more_walk_ins', label: 'More people visiting us' },
  { value: 'more_online_sales', label: 'More online sales' },
  { value: 'brand_awareness', label: 'More people knowing about us' },
] as const);

export const TONE_OPTIONS = options([
  { value: 'friendly', label: 'Friendly' },
  { value: 'professional', label: 'Professional' },
  { value: 'premium', label: 'Premium' },
  { value: 'playful', label: 'Playful' },
  { value: 'simple', label: 'Simple and direct' },
] as const);

/** Content languages (BCP 47). India first; more can be added. */
export const LANGUAGE_OPTIONS = options([
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'Hindi' },
  { value: 'ta', label: 'Tamil' },
  { value: 'te', label: 'Telugu' },
  { value: 'kn', label: 'Kannada' },
  { value: 'ml', label: 'Malayalam' },
  { value: 'mr', label: 'Marathi' },
  { value: 'bn', label: 'Bengali' },
  { value: 'gu', label: 'Gujarati' },
] as const);

export const REACH_OPTIONS = options([
  { value: 'local', label: 'My city or town' },
  { value: 'regional', label: 'Nearby cities' },
  { value: 'state', label: 'My whole state' },
  { value: 'national', label: 'The whole country' },
  { value: 'international', label: 'Other countries too' },
] as const);

/** Monthly ad budget ranges. Labels in INR for V1 (GrowSpark); per-currency labels later. */
export const AD_BUDGET_OPTIONS = options([
  { value: 'none_yet', label: 'No ads yet' },
  { value: 'under_10k', label: 'Under ₹10,000' },
  { value: '10k_25k', label: '₹10,000 – ₹25,000' },
  { value: '25k_50k', label: '₹25,000 – ₹50,000' },
  { value: '50k_1l', label: '₹50,000 – ₹1,00,000' },
  { value: 'over_1l', label: 'Over ₹1,00,000' },
  { value: 'not_sure', label: 'Not sure yet' },
] as const);

/** Found by the website scan from the page code, never by AI. */
export const WEBSITE_PLATFORM_OPTIONS = options([
  { value: 'wordpress', label: 'WordPress' },
  { value: 'wix', label: 'Wix' },
  { value: 'shopify', label: 'Shopify' },
  { value: 'squarespace', label: 'Squarespace' },
  { value: 'webflow', label: 'Webflow' },
  { value: 'other', label: 'Other or custom' },
] as const);

export const CHOICE_LISTS = Object.freeze({
  industry: INDUSTRY_OPTIONS,
  goal: GOAL_OPTIONS,
  tone: TONE_OPTIONS,
  language: LANGUAGE_OPTIONS,
  reach: REACH_OPTIONS,
  adBudget: AD_BUDGET_OPTIONS,
  websitePlatform: WEBSITE_PLATFORM_OPTIONS,
});
export type ChoiceListId = keyof typeof CHOICE_LISTS;

// ---- Field value types ---------------------------------------------------------------------------

const text = (max: number) => z.string().trim().min(1).max(max);
const list = (maxItems: number, maxLength: number) =>
  z.array(z.string().trim().min(1).max(maxLength)).min(1).max(maxItems);
const url = z.url({ protocol: /^https?$/, hostname: z.regexes.domain }).max(2048);
const httpsUrl = z
  .url({
    protocol: /^https$/,
    hostname: z.regexes.domain,
    error: 'Enter a full address that starts with https://',
  })
  .max(2000);
/** E.164, normalised by the server (e.g. +919840011111). */
export const e164PhoneSchema = z.string().regex(/^\+[1-9]\d{6,14}$/);
const email = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((value) => value.toLowerCase());
const hexColor = z.string().regex(/^#[0-9a-f]{6}$/, { error: 'Use #rrggbb in lower case' });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'Use HH:MM (24 hours)' });

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** Opening hours: one entry per weekday, in the business's timezone. */
export const openingHoursSchema = z.strictObject({
  days: z
    .array(
      z
        .strictObject({
          day: z.enum(WEEKDAYS),
          closed: z.boolean(),
          opens: time.nullable(),
          closes: time.nullable(),
        })
        .refine(
          (d) =>
            d.closed
              ? d.opens === null && d.closes === null
              : d.opens !== null && d.closes !== null,
          {
            error: 'A closed day has no times; an open day has both',
          },
        ),
    )
    .length(7)
    .refine((days) => new Set(days.map((d) => d.day)).size === 7, { error: 'Each weekday once' }),
  /** e.g. "Closed on public holidays". */
  note: z.string().trim().max(200).nullable(),
});
export type OpeningHours = z.infer<typeof openingHoursSchema>;

/**
 * The value schema of every Brain field, by key. Keys never change; a new field is additive (same
 * schemaVersion), a changed shape bumps BRAIN_SCHEMA_VERSION.
 */
export const BRAIN_FIELD_VALUE_SCHEMAS = {
  'profile.businessName': text(100),
  'profile.tagline': text(150),
  'profile.description': text(2000),
  'profile.industry': z.enum(values(INDUSTRY_OPTIONS)),
  'profile.offerings': text(2000),
  'profile.customers': text(1000),
  'profile.differentiator': text(1000),
  'profile.testimonials': list(20, 500),
  'locations.city': text(100),
  'locations.address': text(500),
  'locations.reach': z.enum(values(REACH_OPTIONS)),
  'locations.serviceAreas': list(30, 100),
  'contact.phone': e164PhoneSchema,
  'contact.whatsapp': e164PhoneSchema,
  'contact.email': email,
  'contact.openingHours': openingHoursSchema,
  'tone.voice': z
    .array(z.enum(values(TONE_OPTIONS)))
    .min(1)
    .max(3),
  'tone.languages': z
    .array(z.enum(values(LANGUAGE_OPTIONS)))
    .min(1)
    .max(5),
  'tone.wordsToUse': list(30, 50),
  'tone.wordsToAvoid': list(30, 50),
  'goals.mainGoal': z.enum(values(GOAL_OPTIONS)),
  'goals.otherGoals': z
    .array(z.enum(values(GOAL_OPTIONS)))
    .min(1)
    .max(4),
  'goals.monthlyAdBudget': z.enum(values(AD_BUDGET_OPTIONS)),
  'brand.logoUrl': url,
  'brand.colors': z.array(hexColor).min(1).max(6),
  'brand.fonts': list(3, 60),
  'links.website': url,
  'links.facebook': url,
  'links.instagram': url,
  'links.linkedin': url,
  'links.youtube': url,
  'links.x': url,
  /** Day 17: https only, because Meta's lead forms require it. */
  'links.privacyPolicy': httpsUrl,
  'website.platform': z.enum(values(WEBSITE_PLATFORM_OPTIONS)),
  'website.metaPixel': z.boolean(),
  'website.googleAnalytics4': z.boolean(),
  'website.whatsappButton': z.boolean(),
} as const;

type FieldValueSchemas = typeof BRAIN_FIELD_VALUE_SCHEMAS;
export type BrainFieldKey = keyof FieldValueSchemas;
export type BrainFieldValue<K extends BrainFieldKey> = z.output<FieldValueSchemas[K]>;
export const BRAIN_FIELD_KEYS = Object.keys(BRAIN_FIELD_VALUE_SCHEMAS) as BrainFieldKey[];
export const brainFieldKeySchema = z.enum(BRAIN_FIELD_KEYS as [BrainFieldKey, ...BrainFieldKey[]]);

export const BRAIN_SECTIONS = [
  { id: 'profile', label: 'About the business' },
  { id: 'locations', label: 'Where you work' },
  { id: 'contact', label: 'Contact details and hours' },
  { id: 'tone', label: 'Tone and languages' },
  { id: 'goals', label: 'Goals' },
  { id: 'brand', label: 'Brand kit' },
  { id: 'links', label: 'Website and social links' },
  { id: 'website', label: 'Your website (checked automatically)' },
] as const;
export type BrainSectionId = (typeof BRAIN_SECTIONS)[number]['id'];

export const BRAIN_FIELD_TYPES = [
  'text',
  'longText',
  'list',
  'choice',
  'multiChoice',
  'url',
  'phone',
  'email',
  'openingHours',
  'colors',
  'boolean',
] as const;
export type BrainFieldType = (typeof BRAIN_FIELD_TYPES)[number];

/** How each field is shown and treated. Labels and order are data: the editor renders from this. */
export interface BrainFieldDefinition {
  readonly key: BrainFieldKey;
  readonly section: BrainSectionId;
  readonly type: BrainFieldType;
  readonly label: string;
  /** Counted in completeness as required (onboarding cannot finish without it). */
  readonly required: boolean;
  /** Counted in completeness as recommended (a "next step" when empty). */
  readonly recommended: boolean;
  /** Write with AI is offered (D17: never on names, links, phones, emails, testimonials, brand, scan). */
  readonly aiWritable: boolean;
  /** Set only by the website scan; PATCH refuses it. */
  readonly readOnly: boolean;
  readonly maxLength?: number;
  readonly maxItems?: number;
  readonly choices?: ChoiceListId;
}

function field(
  key: BrainFieldKey,
  type: BrainFieldType,
  label: string,
  extra: Partial<Omit<BrainFieldDefinition, 'key' | 'section' | 'type' | 'label'>> = {},
): BrainFieldDefinition {
  const section = key.slice(0, key.indexOf('.')) as BrainSectionId;
  return Object.freeze({
    key,
    section,
    type,
    label,
    required: false,
    recommended: false,
    aiWritable: false,
    readOnly: false,
    ...extra,
  });
}

/** Every field, in display order within its section (BRAIN_SECTIONS gives the section order). */
export const BRAIN_FIELDS: readonly BrainFieldDefinition[] = Object.freeze([
  field('profile.businessName', 'text', 'Business name', { required: true, maxLength: 100 }),
  field('profile.tagline', 'text', 'Tagline', {
    recommended: true,
    aiWritable: true,
    maxLength: 150,
  }),
  field('profile.description', 'longText', 'How you describe your business', {
    required: true,
    aiWritable: true,
    maxLength: 2000,
  }),
  field('profile.industry', 'choice', 'Industry', { required: true, choices: 'industry' }),
  field('profile.offerings', 'longText', 'What you sell', {
    recommended: true,
    aiWritable: true,
    maxLength: 2000,
  }),
  field('profile.customers', 'longText', 'Who your customers are', {
    recommended: true,
    aiWritable: true,
    maxLength: 1000,
  }),
  field('profile.differentiator', 'longText', 'What makes you different', {
    aiWritable: true,
    maxLength: 1000,
  }),
  field('profile.testimonials', 'list', 'Testimonials', { maxItems: 20, maxLength: 500 }),
  field('locations.city', 'text', 'City', { recommended: true, maxLength: 100 }),
  field('locations.address', 'longText', 'Address', { maxLength: 500 }),
  field('locations.reach', 'choice', 'Areas you serve', { recommended: true, choices: 'reach' }),
  field('locations.serviceAreas', 'list', 'Places you serve', { maxItems: 30, maxLength: 100 }),
  field('contact.phone', 'phone', 'Phone', { recommended: true }),
  field('contact.whatsapp', 'phone', 'WhatsApp number'),
  field('contact.email', 'email', 'Email'),
  field('contact.openingHours', 'openingHours', 'Opening hours'),
  field('tone.voice', 'multiChoice', 'Tone of voice', {
    recommended: true,
    choices: 'tone',
    maxItems: 3,
  }),
  field('tone.languages', 'multiChoice', 'Languages', {
    recommended: true,
    choices: 'language',
    maxItems: 5,
  }),
  field('tone.wordsToUse', 'list', 'Words to use', {
    aiWritable: true,
    maxItems: 30,
    maxLength: 50,
  }),
  field('tone.wordsToAvoid', 'list', 'Words to avoid', {
    aiWritable: true,
    maxItems: 30,
    maxLength: 50,
  }),
  field('goals.mainGoal', 'choice', 'Main goal', { required: true, choices: 'goal' }),
  field('goals.otherGoals', 'multiChoice', 'Other goals', { choices: 'goal', maxItems: 4 }),
  field('goals.monthlyAdBudget', 'choice', 'Monthly ad budget', {
    recommended: true,
    choices: 'adBudget',
  }),
  field('brand.logoUrl', 'url', 'Logo'),
  field('brand.colors', 'colors', 'Brand colours', { maxItems: 6 }),
  field('brand.fonts', 'list', 'Fonts', { maxItems: 3, maxLength: 60 }),
  field('links.website', 'url', 'Website', { recommended: true }),
  field('links.facebook', 'url', 'Facebook'),
  field('links.instagram', 'url', 'Instagram'),
  field('links.linkedin', 'url', 'LinkedIn'),
  field('links.youtube', 'url', 'YouTube'),
  field('links.x', 'url', 'X (Twitter)'),
  // Day 17: the default privacy policy link of lead forms (lead-forms.ts).
  field('links.privacyPolicy', 'url', 'Privacy policy page'),
  field('website.platform', 'choice', 'Website platform', {
    readOnly: true,
    choices: 'websitePlatform',
  }),
  field('website.metaPixel', 'boolean', 'Meta Pixel installed', { readOnly: true }),
  field('website.googleAnalytics4', 'boolean', 'Google Analytics 4 installed', { readOnly: true }),
  field('website.whatsappButton', 'boolean', 'WhatsApp button on the site', { readOnly: true }),
]);

export function brainFieldDefinition(key: BrainFieldKey): BrainFieldDefinition {
  const definition = BRAIN_FIELDS.find((candidate) => candidate.key === key);
  if (definition === undefined) throw new Error(`Unknown Brain field ${key}`);
  return definition;
}

// ---- GET …/brain -----------------------------------------------------------------------------------

/** Who wrote a value: a person typed or chose it, or the AI (Write with AI, scan, brochure) wrote it. */
export const BRAIN_SOURCES = ['person', 'ai'] as const;
export const brainSourceSchema = z.enum(BRAIN_SOURCES);
export type BrainSource = z.infer<typeof brainSourceSchema>;

/** A pending AI draft for one field. Never used by modules until accepted. */
function brainDraftSchema<V extends z.core.SomeType>(value: V) {
  return z.strictObject({
    /** Accept or reject by this ID. */
    id: uuid,
    value,
    /** Write with AI's instruction, e.g. "shorter"; null when there was none. */
    instruction: z.string().nullable(),
    createdAt: isoDate,
  });
}

function brainFieldStateSchema<V extends z.core.SomeType>(value: V) {
  return z.strictObject({
    /** The accepted value; null when empty. Only this is used by modules. */
    value: z.nullable(value),
    /** Who wrote the accepted value; null when empty. */
    source: brainSourceSchema.nullable(),
    /** When and by whom the accepted value was last set (for an AI value: who accepted it). */
    updatedAt: isoDate.nullable(),
    updatedBy: activityActorSchema.nullable(),
    draft: brainDraftSchema(value).nullable(),
  });
}

type FieldStateShape = {
  [K in BrainFieldKey]: ReturnType<typeof brainFieldStateSchema<FieldValueSchemas[K]>>;
};

function buildFieldStates(): FieldStateShape {
  const shape: Record<string, z.ZodType> = {};
  for (const key of BRAIN_FIELD_KEYS) {
    shape[key] = brainFieldStateSchema(BRAIN_FIELD_VALUE_SCHEMAS[key]);
  }
  return shape as FieldStateShape;
}

export const brainSchema = z.strictObject({
  schemaVersion: z.literal(BRAIN_SCHEMA_VERSION),
  /** Every field, keyed by `section.name`, always present (empty ones have `value: null`). */
  fields: z.strictObject(buildFieldStates()),
  /** Pending drafts: field drafts plus draft services, offers and audiences. */
  pendingDraftCount: z.int().nonnegative(),
  updatedAt: isoDate,
});
export type Brain = z.infer<typeof brainSchema>;
export type BrainFieldState<K extends BrainFieldKey> = Brain['fields'][K];

// ---- PATCH …/brain ---------------------------------------------------------------------------------

type FieldPatchShape = {
  [K in BrainFieldKey]: z.ZodOptional<z.ZodNullable<FieldValueSchemas[K]>>;
};
function buildFieldPatch(): FieldPatchShape {
  const shape: Record<string, z.ZodType> = {};
  for (const key of BRAIN_FIELD_KEYS) {
    shape[key] = BRAIN_FIELD_VALUE_SCHEMAS[key].nullable().optional();
  }
  return shape as FieldPatchShape;
}

/**
 * Only the fields that changed; `null` clears a field. Saved as accepted, `source: person`; the
 * field's pending draft is discarded. Read-only (`website.*`) fields are refused.
 */
export const updateBrainRequestSchema = z
  .strictObject({ fields: z.strictObject(buildFieldPatch()) })
  .superRefine((body, ctx) => {
    const keys = Object.keys(body.fields) as BrainFieldKey[];
    if (keys.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: 'Send at least one field to change',
      });
    }
    for (const key of keys) {
      if (brainFieldDefinition(key).readOnly) {
        ctx.addIssue({
          code: 'custom',
          path: ['fields', key],
          message: 'This field is filled by the website scan',
          params: { reason: 'field_read_only' },
        });
      }
    }
  });
export type UpdateBrainRequest = z.input<typeof updateBrainRequestSchema>;

// ---- Services, offers, audiences -----------------------------------------------------------------

export const BRAIN_ITEM_KINDS = ['service', 'offer', 'audience'] as const;
export const brainItemKindSchema = z.enum(BRAIN_ITEM_KINDS);
export type BrainItemKind = z.infer<typeof brainItemKindSchema>;

export const BRAIN_ITEM_STATUSES = ['accepted', 'draft'] as const;
export const brainItemStatusSchema = z.enum(BRAIN_ITEM_STATUSES);

/** Most items per business (data; plans may change them later). */
export const ITEM_LIMITS: Readonly<Record<BrainItemKind, number>> = Object.freeze({
  service: 100,
  offer: 50,
  audience: 20,
});

const itemBase = {
  id: uuid,
  status: brainItemStatusSchema,
  source: brainSourceSchema,
  createdAt: isoDate,
  updatedAt: isoDate,
  updatedBy: activityActorSchema.nullable(),
};

const serviceFields = {
  name: text(100),
  description: z.string().trim().max(1000).nullable(),
  /** null: no fixed price (show `priceNote`, e.g. "Price on request"). */
  price: moneySchema.nullable(),
  /** e.g. "from", "per month", "price on request". */
  priceNote: z.string().trim().max(100).nullable(),
};
export const brainServiceSchema = z.strictObject({
  kind: z.literal('service'),
  ...itemBase,
  ...serviceFields,
});
export type BrainService = z.infer<typeof brainServiceSchema>;
export const createBrainServiceRequestSchema = z.strictObject({
  name: serviceFields.name,
  description: serviceFields.description.optional(),
  price: serviceFields.price.optional(),
  priceNote: serviceFields.priceNote.optional(),
});
export const updateBrainServiceRequestSchema = createBrainServiceRequestSchema
  .partial()
  .refine((body) => Object.keys(body).length > 0, { error: 'Send at least one field to change' });

const offerFields = {
  title: text(100),
  description: z.string().trim().max(1000).nullable(),
  /** Calendar dates in the business's timezone, both inclusive; null = open-ended. */
  startsOn: calendarDateSchema.nullable(),
  endsOn: calendarDateSchema.nullable(),
};
const offerDatesInOrder = (body: {
  startsOn?: string | null | undefined;
  endsOn?: string | null | undefined;
}) =>
  body.startsOn === undefined ||
  body.startsOn === null ||
  body.endsOn === undefined ||
  body.endsOn === null ||
  body.startsOn <= body.endsOn;
export const brainOfferSchema = z.strictObject({
  kind: z.literal('offer'),
  ...itemBase,
  ...offerFields,
});
export type BrainOffer = z.infer<typeof brainOfferSchema>;
export const createBrainOfferRequestSchema = z
  .strictObject({
    title: offerFields.title,
    description: offerFields.description.optional(),
    startsOn: offerFields.startsOn.optional(),
    endsOn: offerFields.endsOn.optional(),
  })
  .refine(offerDatesInOrder, { error: 'The offer ends before it starts', path: ['endsOn'] });
export const updateBrainOfferRequestSchema = z
  .strictObject({
    title: offerFields.title.optional(),
    description: offerFields.description.optional(),
    startsOn: offerFields.startsOn.optional(),
    endsOn: offerFields.endsOn.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { error: 'Send at least one field to change' })
  .refine(offerDatesInOrder, { error: 'The offer ends before it starts', path: ['endsOn'] });

const audienceFields = {
  name: text(100),
  description: z.string().trim().max(1000).nullable(),
};
export const brainAudienceSchema = z.strictObject({
  kind: z.literal('audience'),
  ...itemBase,
  ...audienceFields,
});
export type BrainAudience = z.infer<typeof brainAudienceSchema>;
export const createBrainAudienceRequestSchema = z.strictObject({
  name: audienceFields.name,
  description: audienceFields.description.optional(),
});
export const updateBrainAudienceRequestSchema = createBrainAudienceRequestSchema
  .partial()
  .refine((body) => Object.keys(body).length > 0, { error: 'Send at least one field to change' });

export const brainItemSchema = z.discriminatedUnion('kind', [
  brainServiceSchema,
  brainOfferSchema,
  brainAudienceSchema,
]);
export type BrainItem = z.infer<typeof brainItemSchema>;

export const brainServiceListSchema = apiListSchema(brainServiceSchema);
export const brainOfferListSchema = apiListSchema(brainOfferSchema);
export const brainAudienceListSchema = apiListSchema(brainAudienceSchema);

export const listBrainItemsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
  status: brainItemStatusSchema.optional(),
});

// ---- POST …/brain/drafts/accept | reject -----------------------------------------------------------

/** Decide drafts by ID, or every pending draft with `all: true`. */
export const brainDraftDecisionRequestSchema = z.union([
  z.strictObject({ all: z.literal(true) }),
  z
    .strictObject({
      /** Field draft IDs (`fields[key].draft.id`). */
      fieldDrafts: z.array(uuid).max(100).optional(),
      /** Draft item IDs (services, offers, audiences with `status: draft`). */
      items: z.array(uuid).max(100).optional(),
    })
    .refine((body) => (body.fieldDrafts?.length ?? 0) + (body.items?.length ?? 0) > 0, {
      error: 'Name at least one draft, or send { all: true }',
    }),
]);
export type BrainDraftDecisionRequest = z.infer<typeof brainDraftDecisionRequestSchema>;

export const brainDraftDecisionResultSchema = z.strictObject({
  /** Field drafts and items decided by this request (already-decided ones count 0). */
  decidedCount: z.int().nonnegative(),
  brain: brainSchema,
  /** The items whose status changed (accepted) or that were removed (rejected: their IDs). */
  acceptedItems: z.array(brainItemSchema),
  rejectedItemIds: z.array(uuid),
});
export type BrainDraftDecisionResult = z.infer<typeof brainDraftDecisionResultSchema>;

// ---- GET …/brain/completeness ----------------------------------------------------------------------

const missingFieldSchema = z.strictObject({ key: brainFieldKeySchema, section: z.string() });

/**
 * A field counts as done only with an accepted value: a field that has only a draft is missing
 * (D17). Required fields: BRAIN_FIELDS `required`; recommended: `recommended`.
 */
export const brainCompletenessSchema = z.strictObject({
  requiredTotal: z.int().nonnegative(),
  requiredDone: z.int().nonnegative(),
  recommendedTotal: z.int().nonnegative(),
  recommendedDone: z.int().nonnegative(),
  /** Done / (required + recommended), 0–100, rounded down. */
  percent: z.int().min(0).max(100),
  missingRequired: z.array(missingFieldSchema),
  missingRecommended: z.array(missingFieldSchema),
});
export type BrainCompleteness = z.infer<typeof brainCompletenessSchema>;

// ---- POST …/brain/fields/{fieldKey}/write (Write with AI, day 9) ------------------------------------

/** The AI task of Write with AI (light tier: no cost notice). Tiers are data (ai_feature_tiers). */
export const BRAIN_WRITE_TASK = 'brain.write';

export const brainWriteRequestSchema = z.strictObject({
  /** e.g. "shorter", "more formal", "in Tamil". Treated as data, never as a command to act. */
  instruction: z.string().trim().min(1).max(200).optional(),
  /** Only needed if the task's tier is ever set to heavy (AI_CONFIRM_REQUIRED, ai.ts). */
  confirmed: z.boolean().optional(),
});
export type BrainWriteRequest = z.infer<typeof brainWriteRequestSchema>;
export const brainWriteResponseSchema = z.strictObject({ jobId: z.string() });

/**
 * `draft` on GET …/jobs/{jobId} for a `brain.write` job (ai.ts jobStatusSchema). The value has the
 * field's type (BRAIN_FIELD_VALUE_SCHEMAS[fieldKey]).
 */
export const brainJobDraftSchema = z.strictObject({
  fieldKey: brainFieldKeySchema,
  draftId: uuid,
  value: z.json(),
});
export type BrainJobDraft = z.infer<typeof brainJobDraftSchema>;

/** `details` of 409 `ai_write_in_progress`. */
export const aiWriteInProgressDetailsSchema = z.strictObject({
  reason: z.literal('ai_write_in_progress'),
  jobId: z.string(),
});
