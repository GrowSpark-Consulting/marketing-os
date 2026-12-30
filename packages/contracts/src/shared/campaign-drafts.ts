/**
 * The campaign wizard's drafts (Week 3 plan day 17; V1 plan 3.1 "Creating a campaign"; D26, D27).
 * Contract first, for Developer B's wizard. A draft lives only in Marketing OS: nothing here creates
 * anything on Meta (that is the submit of day 19).
 *
 * Base: /api/v1/businesses/{businessId}
 * GET    …/campaign-drafts                      ?cursor&limit&status → campaignDraftListSchema    (any member)
 * POST   …/campaign-drafts                      createCampaignDraftRequestSchema → 201 campaignDraftSchema (Owner, Admin, Editor: drafts.write)
 * GET    …/campaign-drafts/{draftId}                              → campaignDraftSchema        (any member)
 * PATCH  …/campaign-drafts/{draftId}/steps/{step}   the step's request schema → campaignDraftSchema (drafts.write)
 * DELETE …/campaign-drafts/{draftId}                              → 204                        (drafts.write)
 * POST   …/campaign-drafts/{draftId}/submit         publish it (day 19: campaigns.ts) → 202 campaignSchema     (drafts.write)
 * POST   …/campaign-drafts/{draftId}/checklist      "check again" (day 18: campaign-checklist.ts) → campaignDraftSchema (drafts.write)
 * GET    …/campaign-drafts/{draftId}/targeting/locations       ?q&types&countryCode → locationSearchResultSchema (drafts.write)
 * GET    …/campaign-drafts/{draftId}/targeting/interests       ?q   → interestSearchResultSchema  (drafts.write)
 * GET    …/campaign-drafts/{draftId}/targeting/saved-audiences      → savedAudienceListSchema     (drafts.write)
 * GET    …/campaign-drafts/{draftId}/audience-estimate              → audienceEstimateSchema      (drafts.write)
 *
 * Steps (`{step}` in the URL; the same step under its camelCase key in `steps`)
 *   1 `campaign`, 2 `ad_set`, 3 `ad`, 4 `lead_collection` (day 18: campaign-ad-steps.ts, with the AI
 *   routes) are open. 5 `payment`, 6 `review` (day 19): placeholders, `available: false`; PATCH on them
 *   is 409 `step_not_available`.
 *
 * Saving a step (PATCH)
 * - Send only the fields that changed. A field left out keeps its value; `null` clears it.
 * - **Saved, with issues.** Well-formed input that breaks a rule is saved, and the answer (200) lists
 *   the problems of the step in `issues`: `{ path, code, message }`, `path` inside the step's data
 *   (`budget`, `locations.0.radiusKm`). A half-filled step is `incomplete`, a rule broken is `invalid`,
 *   ready is `valid`. Show `message` next to the field; it is plain English. `warnings` never block.
 * - **Refused (400), nothing saved:** a value of the wrong shape, a goal that is not switched on
 *   (`goal_not_available`), a location, interest or saved audience Meta does not know, and an image,
 *   form or way of collecting leads that this business does not have (day 18).
 * - Saving one step re-checks the others (the special ad category in step 1 limits step 2, the way leads
 *   are collected in step 4 limits the buttons of step 3).
 * - GET re-checks the draft against today's date and the current spend limit. The list shows each step's
 *   status as of the last save.
 * - Two people may edit at once: each saved field keeps the last value sent.
 *
 * Money and time: amounts are in the AD ACCOUNT's currency (minor units) and dates are wall-clock times
 * in the AD ACCOUNT's timezone (`2026-12-30T09:00`, no offset). `adAccount` gives both, with
 * `currency_mismatch` / `timezone_mismatch` when they are not the business's.
 *
 * Locations and interests are always picked from a search, never typed: send the `key` or `id` the
 * search returned. The server fills in the names from Meta, never from the request.
 *
 * Goals: only `leads` is switched on. `goals` on the draft says which can be chosen (feature flags).
 *
 * Idempotency-Key (D15) on POST …/campaign-drafts.
 * Errors: 400 VALIDATION_ERROR (`details.issues`), 401, 403 FORBIDDEN (Viewer), 404 (another business,
 * rule 4), 409 CONFLICT (`details.reason`: CAMPAIGN_DRAFT_CONFLICT_REASONS, META_CONFLICT_REASONS),
 * 429, 503 SERVICE_UNAVAILABLE (META_UNAVAILABLE_REASONS).
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import { apiListSchema, paginationQuerySchema } from './api.js';
import {
  adPolicyCheckResultSchema,
  adStepDataSchema,
  callToActionSchema,
  leadCollectionStepDataSchema,
  leadMethodAvailabilitySchema,
} from './campaign-ad-steps.js';
import { launchChecklistSchema } from './campaign-checklist.js';
import { moneySchema } from './money.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });
const metaId = z.string().regex(/^\d{1,32}$/);
const countryCode = z.string().regex(/^[A-Z]{2}$/, { error: 'Use a two-letter country code' });

/** The layout version of a draft's step data. Bumped when a saved step changes shape. */
export const CAMPAIGN_DRAFT_SCHEMA_VERSION = 1;

export const CAMPAIGN_DRAFT_STATUSES = ['draft', 'submitted'] as const;
export const campaignDraftStatusSchema = z.enum(CAMPAIGN_DRAFT_STATUSES);

/** The six steps, in order (V1 plan 3.1). */
export const CAMPAIGN_STEPS = [
  'campaign',
  'ad_set',
  'ad',
  'lead_collection',
  'payment',
  'review',
] as const;
export const campaignStepSchema = z.enum(CAMPAIGN_STEPS);
export type CampaignStep = z.infer<typeof campaignStepSchema>;

export const CAMPAIGN_STEP_STATUSES = [
  /** Never saved. */
  'not_started',
  /** Saved; something required is still missing. */
  'incomplete',
  /** Saved; a value breaks a rule. */
  'invalid',
  /** Ready. */
  'valid',
] as const;
export const campaignStepStatusSchema = z.enum(CAMPAIGN_STEP_STATUSES);
export type CampaignStepStatus = z.infer<typeof campaignStepStatusSchema>;

export const CAMPAIGN_DRAFT_LIMITS = Object.freeze({
  nameMax: 200,
  locationsMax: 50,
  interestsMax: 50,
  searchMin: 2,
  searchMax: 80,
  /** Meta: ad set ages 13–65 (65 means 65+). Marketing OS starts at 18. */
  ageMin: 18,
  ageMax: 65,
  /** Meta: 17–80 km around a city, 1–80 km around an address. */
  cityRadiusMinKm: 17,
  addressRadiusMinKm: 1,
  radiusMaxKm: 80,
});

// ---- Step 1: campaign ----------------------------------------------------------------------------------

export const CAMPAIGN_GOALS = [
  'leads',
  'whatsapp_chats',
  'website_visits',
  'calls',
  'followers',
] as const;
export const campaignGoalSchema = z.enum(CAMPAIGN_GOALS);
export type CampaignGoal = z.infer<typeof campaignGoalSchema>;

/** Labels of the V1 plan 3.1 (data: wording may change, values never). */
export const CAMPAIGN_GOAL_OPTIONS = Object.freeze([
  { value: 'leads', label: 'Get leads' },
  { value: 'whatsapp_chats', label: 'Get WhatsApp chats' },
  { value: 'website_visits', label: 'Get website visits' },
  { value: 'calls', label: 'Get calls' },
  { value: 'followers', label: 'Grow followers' },
] as const satisfies readonly { value: CampaignGoal; label: string }[]);

/**
 * Meta's special ad categories (Marketing API, read 27 Dec 2026), lower-cased. Meta requires the
 * declaration on every campaign; `none` is an answer. "Credit" became
 * `financial_products_services` in January 2025.
 */
export const SPECIAL_AD_CATEGORIES = [
  'none',
  'housing',
  'employment',
  'financial_products_services',
  'issues_elections_politics',
] as const;
export const specialAdCategorySchema = z.enum(SPECIAL_AD_CATEGORIES);
export type SpecialAdCategory = z.infer<typeof specialAdCategorySchema>;

/** Wording and order approved by Raja, 30 Dec 2026 (D26). */
export const SPECIAL_AD_CATEGORY_OPTIONS = Object.freeze([
  { value: 'housing', label: 'Housing: homes, plots or rentals' },
  { value: 'employment', label: 'Jobs: job openings or hiring' },
  {
    value: 'financial_products_services',
    label: 'Credit and money: loans, cards, insurance or investments',
  },
  { value: 'issues_elections_politics', label: 'Social issues, elections or politics' },
  { value: 'none', label: 'None of these' },
] as const satisfies readonly { value: SpecialAdCategory; label: string }[]);

export const BUDGET_TYPES = ['daily', 'lifetime'] as const;
/**
 * Where the budget sits on Meta: `campaign` (Advantage campaign budget: Meta shares it between ad sets)
 * or `ad_set`. Never both. The amount is step 2's `budget` either way.
 */
export const BUDGET_LEVELS = ['campaign', 'ad_set'] as const;

const campaignName = z.string().trim().min(1).max(CAMPAIGN_DRAFT_LIMITS.nameMax);
const specialAdCategories = z
  .array(specialAdCategorySchema)
  .min(1)
  .refine((list) => new Set(list).size === list.length, { error: 'Each category once' })
  .refine((list) => list.length === 1 || !list.includes('none'), {
    error: '"None of these" cannot be combined with a category',
  });

export const campaignStepDataSchema = z.strictObject({
  name: z.string().nullable(),
  goal: campaignGoalSchema.nullable(),
  /** `['none']` when declared as none; null while not answered. */
  specialAdCategories: z.array(specialAdCategorySchema).nullable(),
  budgetType: z.enum(BUDGET_TYPES).nullable(),
  /** Starts as `campaign`. */
  budgetLevel: z.enum(BUDGET_LEVELS),
});
export type CampaignStepData = z.infer<typeof campaignStepDataSchema>;

export const saveCampaignStepRequestSchema = z.strictObject({
  name: campaignName.nullable().optional(),
  goal: campaignGoalSchema.nullable().optional(),
  specialAdCategories: specialAdCategories.nullable().optional(),
  budgetType: z.enum(BUDGET_TYPES).nullable().optional(),
  budgetLevel: z.enum(BUDGET_LEVELS).optional(),
});
export type SaveCampaignStepRequest = z.infer<typeof saveCampaignStepRequestSchema>;

// ---- Step 2: ad set ------------------------------------------------------------------------------------

/** What the location search finds. `business_address` is the address in the Business Brain. */
export const SEARCHABLE_LOCATION_TYPES = ['country', 'region', 'city', 'zip'] as const;
export const LOCATION_TYPES = [...SEARCHABLE_LOCATION_TYPES, 'business_address'] as const;
export const locationTypeSchema = z.enum(LOCATION_TYPES);

export const draftLocationSchema = z.strictObject({
  type: locationTypeSchema,
  /** Meta's key; null for `business_address`. */
  key: z.string().nullable(),
  /** The place's name, or the address used. */
  name: z.string(),
  /** The state, for a city or postcode. */
  region: z.string().nullable(),
  countryCode: countryCode.nullable(),
  /** Around a city or the address. Null for a city: the city itself. */
  radiusKm: z.int().nullable(),
});
export type DraftLocation = z.infer<typeof draftLocationSchema>;

const radiusKm = z.int().min(1).max(1000);
export const draftLocationInputSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('country'), key: countryCode }),
  z.strictObject({ type: z.literal('region'), key: metaId }),
  z.strictObject({
    type: z.literal('city'),
    key: metaId,
    radiusKm: radiusKm.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('zip'),
    key: z
      .string()
      .regex(/^[A-Z]{2}:[A-Za-z0-9 -]{1,16}$/, { error: 'Pick a postcode found by the search' }),
  }),
  z.strictObject({ type: z.literal('business_address'), radiusKm }),
]);
export type DraftLocationInput = z.infer<typeof draftLocationInputSchema>;

export const GENDERS = ['all', 'female', 'male'] as const;
export const PLACEMENT_PLATFORMS = ['facebook', 'instagram'] as const;
export const draftPlacementsSchema = z.discriminatedUnion('mode', [
  /** Meta chooses where the ads show (its recommendation). */
  z.strictObject({ mode: z.literal('automatic') }),
  z.strictObject({
    mode: z.literal('manual'),
    platforms: z
      .array(z.enum(PLACEMENT_PLATFORMS))
      .min(1)
      .refine((list) => new Set(list).size === list.length, { error: 'Each platform once' }),
  }),
]);

/** A wall-clock time in the ad account's timezone, to the minute: `2026-12-30T09:00`. */
export const localDateTimeSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/, {
    error: 'Use a date and time like 2026-12-30T09:00',
  })
  .refine(
    (value) => {
      const [y = 0, m = 0, d = 0] = value.slice(0, 10).split('-').map(Number);
      const date = new Date(Date.UTC(y, m - 1, d));
      return date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
    },
    { error: 'There is no such date' },
  );

const namedMetaObject = z.strictObject({ id: metaId, name: z.string() });

export const adSetStepDataSchema = z.strictObject({
  /** At least one is needed. */
  locations: z.array(draftLocationSchema),
  ageMin: z.int(),
  /** 65 means 65 and older. */
  ageMax: z.int(),
  gender: z.enum(GENDERS),
  /** People interested in any of these; empty: everyone the other choices allow. */
  interests: z.array(namedMetaObject),
  /** An audience saved in Ads Manager, used instead of locations, age, gender and interests. */
  savedAudience: namedMetaObject.nullable(),
  placements: draftPlacementsSchema,
  /** In the ad account's currency: per day or in total (step 1 `budgetType`). */
  budget: moneySchema.nullable(),
  /** In the ad account's timezone. `startsAt` null: as soon as the campaign is published. */
  startsAt: localDateTimeSchema.nullable(),
  /** Null: no end (a daily budget only). */
  endsAt: localDateTimeSchema.nullable(),
  /** The same two moments in UTC. */
  startsAtUtc: isoDate.nullable(),
  endsAtUtc: isoDate.nullable(),
});
export type AdSetStepData = z.infer<typeof adSetStepDataSchema>;

export const saveAdSetStepRequestSchema = z.strictObject({
  /** The whole list, each once. */
  locations: z
    .array(draftLocationInputSchema)
    .max(CAMPAIGN_DRAFT_LIMITS.locationsMax)
    .refine(
      (list) =>
        new Set(list.map((l) => `${l.type}:${l.type === 'business_address' ? '' : l.key}`)).size ===
        list.length,
      { error: 'Each location once' },
    )
    .nullable()
    .optional(),
  ageMin: z.int().min(0).max(120).optional(),
  ageMax: z.int().min(0).max(120).optional(),
  gender: z.enum(GENDERS).optional(),
  /** The whole list, each once: the IDs the interest search returned. */
  interests: z
    .array(z.strictObject({ id: metaId }))
    .max(CAMPAIGN_DRAFT_LIMITS.interestsMax)
    .refine((list) => new Set(list.map((i) => i.id)).size === list.length, {
      error: 'Each interest once',
    })
    .nullable()
    .optional(),
  savedAudience: z.strictObject({ id: metaId }).nullable().optional(),
  placements: draftPlacementsSchema.optional(),
  budget: moneySchema.nullable().optional(),
  startsAt: localDateTimeSchema.nullable().optional(),
  endsAt: localDateTimeSchema.nullable().optional(),
});
export type SaveAdSetStepRequest = z.infer<typeof saveAdSetStepRequestSchema>;

// ---- Issues and warnings -------------------------------------------------------------------------------

/** `issues[].code` of a step (the step is saved; these must be fixed before it can be submitted). */
export const CAMPAIGN_STEP_ISSUE_CODES = [
  /** The field is still empty (the step is `incomplete`). */
  'required',
  /** The goal was switched off after it was chosen. */
  'goal_not_available',
  /** `business_address` was chosen but the Business Brain has no accepted address. */
  'business_address_missing',
  'age_out_of_range',
  'age_order',
  'radius_out_of_range',
  /** A saved audience brings its own locations, age, gender and interests. */
  'saved_audience_with_targeting',
  /** The budget is not in the ad account's currency. */
  'budget_currency',
  /** Below Meta's minimum for the ad account's currency. */
  'budget_below_minimum',
  /** With the ad account's other campaigns, more than its monthly spend limit (ad-spend.ts, D27). */
  'budget_over_monthly_cap',
  'start_in_past',
  'end_before_start',
  /** A lifetime budget needs an end date. */
  'end_required',
  /** A daily budget needs a campaign longer than 24 hours. */
  'run_too_short',
  /** Meta's rules for housing, employment and financial ads. */
  'special_category_age',
  'special_category_gender',
  'special_category_interests',
  'special_category_saved_audience',
  'special_category_zip',
  'special_category_radius',
  /** Meta does not allow ads on social issues, elections or politics in the EU. */
  'special_category_not_allowed_in_eu',
  // Step 3 (day 18). `path`: `cards.{i}.mediaId` for an image, else the field.
  /** More than one image for `single_image`. (Too few for a carousel is `required`.) */
  'card_count',
  /** The image was deleted from the media library, or could not be prepared. */
  'image_missing',
  /** Still being prepared: save or reload in a moment. */
  'image_not_ready',
  /** Not a JPG or PNG image (a video, a GIF or a WebP). */
  'image_type',
  'image_too_large',
  'image_too_small',
  /** Too tall or too wide for a feed ad. */
  'image_shape',
  /** Facebook did not take this file. */
  'image_refused',
  /** The button does not go with the way leads are collected (step 4). */
  'call_to_action_not_allowed',
  // A video ad (day 22). `path`: `video.mediaId`, or `video.thumbnail` (`required` while none is chosen; the
  // `image_…` codes for a picture of the media library).
  /** The video was deleted from the media library, or could not be prepared. */
  'video_missing',
  /** The media library is still preparing it. */
  'video_not_ready',
  /** Not an MP4 video. */
  'video_type',
  'video_too_large',
  /** It breaks a rule of Facebook, or Facebook could not use it: `message` says why. */
  'video_failed',
  // Step 4 (day 18).
  /** This way was switched off, or does not go with the goal any more. */
  'method_not_available',
  /** The form is archived, was deleted, or its Page is no longer connected. */
  'lead_form_not_usable',
] as const;

/** `warnings[].code` of a step: worth showing, never blocking. */
export const CAMPAIGN_STEP_WARNING_CODES = [
  /** No monthly spend limit for this ad account yet: one must be set before publishing (D27). */
  'monthly_cap_not_set',
  /** The limit is in another currency than the ad account, so it could not be compared. */
  'monthly_cap_other_currency',
  /** Meta's minimum could not be read just now; it is checked again on the next save. */
  'minimum_budget_unknown',
  /** Above the lowest minimum, but Meta may ask for more for this goal. */
  'budget_may_be_too_low',
  /** Longer than what Facebook usually shows: the end may be cut off (step 3). */
  'text_may_be_cut',
  /** A carousel image that is not square: Facebook cuts its edges off (step 3). */
  'image_will_be_cropped',
] as const;

export const campaignStepIssueSchema = z.strictObject({
  /** Inside the step's data, e.g. `budget` or `locations.0.radiusKm`. */
  path: z.string(),
  code: z.enum(CAMPAIGN_STEP_ISSUE_CODES),
  message: z.string(),
});
export type CampaignStepIssue = z.infer<typeof campaignStepIssueSchema>;
export const campaignStepWarningSchema = z.strictObject({
  path: z.string(),
  code: z.enum(CAMPAIGN_STEP_WARNING_CODES),
  message: z.string(),
});
export type CampaignStepWarning = z.infer<typeof campaignStepWarningSchema>;

/** `details.issues[].code` on a 400 of these routes (beyond Zod's own): nothing was saved. */
export const CAMPAIGN_DRAFT_REFUSED_CODES = [
  /** `adAccountId` is not an ad account of this business. */
  'unknown_asset',
  'goal_not_available',
  /** Meta does not know this location, interest or saved audience: pick it from the search. */
  'unknown_location',
  'unknown_interest',
  'unknown_saved_audience',
  /** Not an item of this business's media library (or deleted): pick it again (step 3). */
  'unknown_media',
  /** Not a lead form of this business (step 4). */
  'unknown_lead_form',
  /** This way of collecting leads is not switched on, or not for this goal (step 4). */
  'method_not_available',
] as const;

/** `details.reason` on a 409 (besides META_CONFLICT_REASONS). */
export const CAMPAIGN_DRAFT_CONFLICT_REASONS = [
  /** No ad account chosen in Connected Accounts (or the one given is not selected or not usable). */
  'ad_account_not_selected',
  /** A submitted draft can no longer be changed or deleted. */
  'draft_submitted',
  /** The step is not open yet (steps 5 and 6). */
  'step_not_available',
  /** Someone else kept saving this draft at the same moment: reload and try again. */
  'draft_changed',
] as const;

// ---- The draft -----------------------------------------------------------------------------------------

const stepBase = {
  status: campaignStepStatusSchema,
  issues: z.array(campaignStepIssueSchema),
  warnings: z.array(campaignStepWarningSchema),
  savedAt: isoDate.nullable(),
};

/** Steps 5 and 6 until day 19 fills them in. Their `data` gets its own shape then. */
export const placeholderStepSchema = z.strictObject({
  ...stepBase,
  /** False: this step cannot be saved yet. */
  available: z.boolean(),
  data: z.record(z.string(), z.json()).nullable(),
});

export const campaignStepsSchema = z.strictObject({
  campaign: z.strictObject({ ...stepBase, data: campaignStepDataSchema }),
  adSet: z.strictObject({ ...stepBase, data: adSetStepDataSchema }),
  /** Optional since day 18 fills them in: the server always sends them. */
  ad: z
    .strictObject({
      ...stepBase,
      available: z.boolean(),
      data: adStepDataSchema,
      /** The buttons that go with step 4 (all that are possible while step 4 is empty). */
      callToActions: z.array(callToActionSchema),
      /** The AI's last look at the texts as they are now; null: not checked since they changed. */
      policyCheck: adPolicyCheckResultSchema.nullable(),
    })
    .optional(),
  leadCollection: z
    .strictObject({
      ...stepBase,
      available: z.boolean(),
      data: leadCollectionStepDataSchema,
      /** The ways that go with the goal, and whether each can be chosen now. */
      methods: z.array(leadMethodAvailabilitySchema),
    })
    .optional(),
  payment: placeholderStepSchema.optional(),
  review: placeholderStepSchema.optional(),
});

/** The ad account the draft is for, fixed when the draft is created. */
export const draftAdAccountSchema = z.strictObject({
  /** Our asset ID; null once the ad account is no longer connected. */
  assetId: uuid.nullable(),
  externalId: metaId,
  name: z.string(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** IANA name; the draft's dates are in it. */
  timezone: z.string(),
  /** The Connected Accounts warnings: amounts or dates are not in the business's own. */
  warnings: z.array(z.enum(['currency_mismatch', 'timezone_mismatch'])),
});

/** What step 2 may contain, from step 1's special ad category: hide or lock what is not allowed. */
export const targetingRulesSchema = z.strictObject({
  /** The age range is fixed at `ageMin`–`ageMax`. */
  ageLocked: z.boolean(),
  genderLocked: z.boolean(),
  interestsAllowed: z.boolean(),
  savedAudiencesAllowed: z.boolean(),
  zipsAllowed: z.boolean(),
  /** A city or address needs at least this radius; null: no such rule. */
  minRadiusKm: z.int().nullable(),
  /** The lower minimum Meta allows in Europe; null: no such rule. */
  minRadiusKmEurope: z.int().nullable(),
});
export type TargetingRules = z.infer<typeof targetingRulesSchema>;

export const campaignDraftSchema = z.strictObject({
  id: uuid,
  status: campaignDraftStatusSchema,
  schemaVersion: z.int().positive(),
  /**
   * Goes up with every saved change, not with a new check. Send it with …/submit (campaigns.ts). Always sent.
   * Optional only in this type, until the web test for a draft without it (campaign-submit.test.tsx) is changed.
   */
  version: z.int().positive().optional(),
  adAccount: draftAdAccountSchema,
  /** Every goal, and whether it can be chosen for this business now. */
  goals: z.array(z.strictObject({ goal: campaignGoalSchema, available: z.boolean() })),
  targetingRules: targetingRulesSchema,
  steps: campaignStepsSchema,
  /** What still stops this campaign (campaign-checklist.ts). Optional since day 18: always sent. */
  checklist: launchChecklistSchema.optional(),
  /**
   * The campaign made from this draft, while it is `submitted` (campaigns.ts). Optional since day 19: always
   * sent.
   */
  campaignId: uuid.nullable().optional(),
  createdBy: activityActorSchema,
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type CampaignDraft = z.infer<typeof campaignDraftSchema>;

export const campaignDraftSummarySchema = z.strictObject({
  id: uuid,
  status: campaignDraftStatusSchema,
  /** The campaign's name; null while it has none. */
  name: z.string().nullable(),
  goal: campaignGoalSchema.nullable(),
  adAccount: z.strictObject({ externalId: metaId, name: z.string() }),
  /** As of the last save. */
  stepStatuses: z.strictObject({
    campaign: campaignStepStatusSchema,
    adSet: campaignStepStatusSchema,
    ad: campaignStepStatusSchema.optional(),
    leadCollection: campaignStepStatusSchema.optional(),
    payment: campaignStepStatusSchema.optional(),
    review: campaignStepStatusSchema.optional(),
  }),
  createdBy: activityActorSchema,
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type CampaignDraftSummary = z.infer<typeof campaignDraftSummarySchema>;
/** Newest first. */
export const campaignDraftListSchema = apiListSchema(campaignDraftSummarySchema);

export const createCampaignDraftRequestSchema = z.strictObject({
  /** Our asset ID of a selected ad account. Default: the business's default, or the selected one. */
  adAccountId: uuid.optional(),
  /** Saved as step 1's name. */
  name: campaignName.optional(),
});
export type CreateCampaignDraftRequest = z.infer<typeof createCampaignDraftRequestSchema>;

export const listCampaignDraftsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
  status: campaignDraftStatusSchema.optional(),
});

// ---- Targeting search and estimate ---------------------------------------------------------------------

const searchText = z
  .string()
  .trim()
  .min(CAMPAIGN_DRAFT_LIMITS.searchMin)
  .max(CAMPAIGN_DRAFT_LIMITS.searchMax);

export const searchLocationsQuerySchema = z.strictObject({
  q: searchText,
  /** Comma separated, e.g. `city,region`. Default: all. */
  types: z
    .string()
    .transform((value) => value.split(','))
    .pipe(z.array(z.enum(SEARCHABLE_LOCATION_TYPES)).min(1))
    .optional(),
  /** Only places in this country. */
  countryCode: countryCode.optional(),
});
export type SearchLocationsQuery = z.infer<typeof searchLocationsQuerySchema>;

export const searchInterestsQuerySchema = z.strictObject({ q: searchText });

/** At most 25 results; `nextCursor` is always null. An unknown text gives an empty list. */
export const locationSearchResultSchema = apiListSchema(
  z.strictObject({
    type: z.enum(SEARCHABLE_LOCATION_TYPES),
    key: z.string(),
    name: z.string(),
    region: z.string().nullable(),
    countryCode: countryCode.nullable(),
    countryName: z.string().nullable(),
  }),
);
export type LocationSearchResult = z.infer<typeof locationSearchResultSchema>;

export const interestSearchResultSchema = apiListSchema(
  z.strictObject({
    id: metaId,
    name: z.string(),
    /** Where it sits in Meta's list, e.g. ["Interests", "Fitness and wellness", "Yoga"]. */
    path: z.array(z.string()),
  }),
);
export type InterestSearchResult = z.infer<typeof interestSearchResultSchema>;

export const savedAudienceListSchema = apiListSchema(
  z.strictObject({
    id: metaId,
    name: z.string(),
    /** Meta's rough size; null when it gives none. */
    sizeLowerBound: z.int().nonnegative().nullable(),
    sizeUpperBound: z.int().nonnegative().nullable(),
  }),
);
export type SavedAudienceList = z.infer<typeof savedAudienceListSchema>;

export const AUDIENCE_ESTIMATE_STATUSES = [
  'ready',
  /** Choose a location (or a saved audience), or fix step 2's audience first. */
  'audience_incomplete',
  /** Meta gave no number (audience too small, or not ready yet). */
  'no_estimate',
  /** Meta or the connection is not available now. */
  'unavailable',
] as const;
/**
 * How many people the saved step 2 could reach. Always 200: an estimate never blocks anything. The
 * bounds are numbers only when `status` is `ready`.
 */
export const audienceEstimateSchema = z.strictObject({
  status: z.enum(AUDIENCE_ESTIMATE_STATUSES),
  lowerBound: z.int().nonnegative().nullable(),
  upperBound: z.int().nonnegative().nullable(),
});
export type AudienceEstimate = z.infer<typeof audienceEstimateSchema>;

// ---- AI: audience suggestions (day 18; campaign-ad-steps.ts has the other AI routes) ----------------------

export const AUDIENCE_SUGGESTIONS_MAX = 3;

export const audienceSuggestionSchema = z.strictObject({
  name: z.string(),
  /** One line: why this audience, from the Business Brain. Show it with the suggestion. */
  why: z.string(),
  /** With names, to show. Never sent back: `apply` is. */
  locations: z.array(draftLocationSchema),
  interests: z.array(namedMetaObject),
  /** Places and interests the AI named that Facebook does not know: worth a search by hand. */
  notFound: z.array(z.string()),
  /** The body of PATCH …/steps/ad_set when the person accepts. Budget, dates and placements are left alone. */
  apply: z.strictObject({
    locations: z.array(draftLocationInputSchema),
    ageMin: z.int(),
    ageMax: z.int(),
    gender: z.enum(GENDERS),
    interests: z.array(z.strictObject({ id: metaId })),
    savedAudience: z.null(),
  }),
});
export type AudienceSuggestion = z.infer<typeof audienceSuggestionSchema>;

export const audienceSuggestionsSchema = z.strictObject({
  suggestions: z.array(audienceSuggestionSchema).min(1).max(AUDIENCE_SUGGESTIONS_MAX),
  credits: z.int().nonnegative(),
});
export type AudienceSuggestions = z.infer<typeof audienceSuggestionsSchema>;
