/**
 * The campaign wizard's steps 3 (ad) and 4 (lead collection), and its AI help (Week 3 plan day 18; V1
 * plan 3.1, 3.9; D26, D28). Contract first, for Developer B's wizard. The draft itself, how a save
 * works and how rules broken are listed: campaign-drafts.ts.
 *
 * Base: /api/v1/businesses/{businessId}
 * PATCH …/campaign-drafts/{draftId}/steps/ad                saveAdStepRequestSchema → campaignDraftSchema (drafts.write)
 * PATCH …/campaign-drafts/{draftId}/steps/lead_collection   saveLeadCollectionStepRequestSchema → campaignDraftSchema (drafts.write)
 * GET   …/campaign-drafts/{draftId}/video-thumbnails        → adVideoThumbnailListSchema (drafts.write)
 *       409 `video_not_ready` until the video is ready. Show the pictures at once: the addresses are Facebook's and expire.
 * POST  …/campaign-drafts/{draftId}/ad-copy                 writeAdCopyRequestSchema → adCopySchema (drafts.write)
 * POST  …/campaign-drafts/{draftId}/audience-suggestions    no body → audienceSuggestionsSchema (drafts.write)
 * POST  …/campaign-drafts/{draftId}/policy-check            no body → adPolicyCheckSchema (drafts.write)
 *
 * Step 3, the ad
 * - Pick images in the media library (Developer B's picker) and send their asset IDs: `cards`, the whole
 *   list in order. One card for `single_image`, 2 to 10 for `carousel`. A card may carry its own headline
 *   and description; where it has none, the ad's are used.
 * - **Refused (400 `unknown_media`):** an ID that is not in this business's library (or was deleted).
 * - **Saved, with issues:** an image Facebook would not take (type, size, shape, still being prepared).
 * - Saved images are sent to the ad account's image library in the background, once per image and ad
 *   account: `imageStatus` goes from `waiting` to `sent`. `refused`: Facebook did not take the file; pick
 *   another image, or save `cards` again to try once more. Nobody waits for it: it never blocks a save.
 * - **Video (day 22):** format `single_video` with `video: { mediaId }`, an MP4 of the media library; `cards` is
 *   not used then. The video goes to Facebook in the background, once per video and ad account:
 *   `videoStatus` `waiting` → `processing` → `ready`, or `failed` with `reason` in plain words. Read the draft
 *   again every 5 seconds while it is `waiting` or `processing`. Send `video` again to try a failed one again.
 * - The still picture of a video (`thumbnail`) is required: one of Facebook's own, from GET …/video-thumbnails
 *   once the video is `ready` (`{ source: 'suggested', id }`), or an image of the media library, at any time
 *   (`{ source: 'media', mediaId }`). Another video clears it; left out, it stays as it is.
 * - `callToActions` on the step lists the buttons Facebook allows for the way leads are collected in
 *   step 4. When step 4 is changed and the chosen button no longer fits, step 3 becomes `invalid`.
 *
 * Step 4, how leads are collected (`methods` on the step says which can be chosen)
 * - `instant_form`: a form of GET …/lead-forms by its ID. To make a new one: POST …/lead-forms (day 16),
 *   then save its ID here.
 * - `landing_page`: a web address, http or https, on a public domain name.
 * - `whatsapp_chat`: not available yet (`available: false`).
 *
 * AI help (nothing is saved until the person chooses: PATCH the step with what they picked or edited)
 * - **ad-copy:** three variants from the accepted Business Brain, each with a one-line `why`.
 * - **audience-suggestions:** up to three; `apply` is ready to be sent as the body of PATCH …/steps/ad_set.
 * - **policy-check:** possible problems with Facebook's advertising rules in the saved texts. Advice only:
 *   it never blocks. Kept with the draft (`steps.ad.policyCheck`) until the texts change.
 * - Each answer says how many `credits` it used. No cost notice: these are light and medium tasks.
 * - When AI cannot help, everything can still be written by hand: 503 (`details.reason` `ai_paused`,
 *   `ai_unavailable`, `ai_answer_unusable`), 429 (too many AI requests), 409 `brain_too_empty` (nothing
 *   accepted in the Business Brain to write from), 409 `no_ad_text` (policy-check before any text is saved).
 */
import { z } from 'zod';
import { apiListSchema } from './api.js';
import { LANGUAGE_OPTIONS } from './brain.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });
const metaId = z.string().regex(/^\d{1,32}$/);

// ---- Step 3: the ad ------------------------------------------------------------------------------------

/** `single_video` since day 22. */
export const AD_FORMATS = ['single_image', 'carousel', 'single_video'] as const;
export const adFormatSchema = z.enum(AD_FORMATS);
export type AdFormat = z.infer<typeof adFormatSchema>;

export const AD_STEP_LIMITS = Object.freeze({
  carouselCardsMin: 2,
  carouselCardsMax: 10,
  /** What we store. Facebook names no hard limit; it shortens long texts (`recommended`). */
  primaryTextMax: 2000,
  headlineMax: 200,
  descriptionMax: 200,
  /** Longer texts may be cut off on a phone: a warning, never an issue. */
  recommended: Object.freeze({
    single_image: Object.freeze({ primaryText: 125, headline: 40, description: 30 }),
    carousel: Object.freeze({ primaryText: 80, headline: 35, description: 30 }),
    single_video: Object.freeze({ primaryText: 125, headline: 27, description: 30 }),
  }),
  /** Meta's image rules (read 27 Dec 2026). Shape is width ÷ height. */
  image: Object.freeze({
    contentTypes: Object.freeze(['image/jpeg', 'image/png'] as const),
    maxBytes: 30 * 1024 * 1024,
    minSidePx: 600,
    singleRatioMin: 0.8,
    singleRatioMax: 1.91,
  }),
  /**
   * Meta's video rules (read 28 Dec 2026; the strictest where its pages differ, D32). The media library itself
   * takes up to 200 MB. Length and shape are read from the file before it is sent: a video that breaks them
   * becomes `failed`.
   */
  video: Object.freeze({
    contentTypes: Object.freeze(['video/mp4'] as const),
    maxBytes: 2 * 1024 * 1024 * 1024,
    minDurationMs: 1000,
    maxDurationMs: 40 * 60 * 1000,
    minWidthPx: 250,
    ratioMin: 9 / 16,
    ratioMax: 16 / 9,
  }),
  landingPageUrlMax: 2048,
  aiWishMax: 500,
});

/** Meta's call-to-action values we offer, lower-cased. */
export const CALL_TO_ACTIONS = [
  'learn_more',
  'sign_up',
  'get_quote',
  'apply_now',
  'subscribe',
  'download',
  'contact_us',
  'book_now',
  'get_offer',
  'whatsapp_message',
] as const;
export const callToActionSchema = z.enum(CALL_TO_ACTIONS);
export type CallToAction = z.infer<typeof callToActionSchema>;

/** Facebook shows its own wording for each, in the reader's language. */
export const CALL_TO_ACTION_OPTIONS = Object.freeze([
  { value: 'learn_more', label: 'Learn more' },
  { value: 'sign_up', label: 'Sign up' },
  { value: 'get_quote', label: 'Get quote' },
  { value: 'apply_now', label: 'Apply now' },
  { value: 'subscribe', label: 'Subscribe' },
  { value: 'download', label: 'Download' },
  { value: 'contact_us', label: 'Contact us' },
  { value: 'book_now', label: 'Book now' },
  { value: 'get_offer', label: 'Get offer' },
  { value: 'whatsapp_message', label: 'Send WhatsApp message' },
] as const satisfies readonly { value: CallToAction; label: string }[]);

const primaryText = z.string().trim().min(1).max(AD_STEP_LIMITS.primaryTextMax);
const headline = z.string().trim().min(1).max(AD_STEP_LIMITS.headlineMax);
const description = z.string().trim().min(1).max(AD_STEP_LIMITS.descriptionMax);

export const AD_IMAGE_STATUSES = [
  /** Not at Facebook yet: it is sent in the background, or it breaks a rule first (`issues`). */
  'waiting',
  /** In the ad account's image library. */
  'sent',
  /** Facebook did not take this file. */
  'refused',
] as const;

export const adCardSchema = z.strictObject({
  /** The media library's asset ID. */
  mediaId: uuid,
  /** Only for this card; null: the ad's own is used. */
  headline: z.string().nullable(),
  description: z.string().nullable(),
  imageStatus: z.enum(AD_IMAGE_STATUSES),
});
export type AdCard = z.infer<typeof adCardSchema>;

/** 409 of GET …/video-thumbnails. Show `message`. */
export const AD_VIDEO_CONFLICT_REASONS = [
  /** The video is not `ready` yet, or none is chosen. */
  'video_not_ready',
] as const;

/** 400 of the ad step, beside CAMPAIGN_DRAFT_REFUSED_CODES: `details.issues[].code`. */
export const AD_VIDEO_REFUSED_CODES = [
  /** Not one of the pictures Facebook suggests for this video: load the list again. */
  'unknown_thumbnail',
] as const;

export const AD_VIDEO_STATUSES = [
  /** Not (all) at Facebook yet: it is sent in the background. */
  'waiting',
  /** Facebook has it and prepares it. */
  'processing',
  /** It can be used in the ad. */
  'ready',
  /** It cannot be used: `reason`. */
  'failed',
] as const;
export const adVideoStatusSchema = z.enum(AD_VIDEO_STATUSES);
export type AdVideoStatus = z.infer<typeof adVideoStatusSchema>;

/** The still picture shown before the video plays. */
export const adVideoThumbnailSchema = z.discriminatedUnion('source', [
  /** One Facebook made from the video: an `id` of GET …/video-thumbnails. */
  z.strictObject({ source: z.literal('suggested'), id: metaId }),
  /** An image of the media library (JPG or PNG). */
  z.strictObject({ source: z.literal('media'), mediaId: uuid }),
]);
export type AdVideoThumbnail = z.infer<typeof adVideoThumbnailSchema>;

export const adVideoSchema = z.strictObject({
  /** The media library's asset ID. */
  mediaId: uuid,
  videoStatus: adVideoStatusSchema,
  /** Plain English: why it `failed` and what to do; null otherwise. */
  reason: z.string().nullable(),
  /** Read from the file when it is sent; null before that. */
  durationMs: z.int().nonnegative().nullable(),
  width: z.int().positive().nullable(),
  height: z.int().positive().nullable(),
  thumbnail: adVideoThumbnailSchema.nullable(),
});
export type AdVideo = z.infer<typeof adVideoSchema>;

/** At most 20, Facebook's own preferred one first; `nextCursor` is always null. */
export const adVideoThumbnailListSchema = apiListSchema(
  z.strictObject({
    id: metaId,
    /** Facebook's address. It expires: load it at once, never store it. */
    url: z.url({ protocol: /^https$/ }),
    width: z.int().positive().nullable(),
    height: z.int().positive().nullable(),
    preferred: z.boolean(),
  }),
);
export type AdVideoThumbnailList = z.infer<typeof adVideoThumbnailListSchema>;

export const adStepDataSchema = z.strictObject({
  format: adFormatSchema.nullable(),
  cards: z.array(adCardSchema),
  /** For `single_video` (day 22); null: none chosen. Optional since day 22: always sent. */
  video: adVideoSchema.nullable().optional(),
  primaryText: z.string().nullable(),
  headline: z.string().nullable(),
  /** Optional: Facebook shows it in some places only. */
  description: z.string().nullable(),
  callToAction: callToActionSchema.nullable(),
});
export type AdStepData = z.infer<typeof adStepDataSchema>;

export const adCardInputSchema = z.strictObject({
  mediaId: uuid,
  headline: headline.nullable().optional(),
  description: description.nullable().optional(),
});
export const saveAdStepRequestSchema = z.strictObject({
  format: adFormatSchema.nullable().optional(),
  /** The whole list, in the order shown. The same image may be used on several cards. */
  cards: z.array(adCardInputSchema).max(AD_STEP_LIMITS.carouselCardsMax).nullable().optional(),
  /** For `single_video`. The same video sent again tries a `failed` one once more. */
  video: z
    .strictObject({ mediaId: uuid, thumbnail: adVideoThumbnailSchema.nullable().optional() })
    .nullable()
    .optional(),
  primaryText: primaryText.nullable().optional(),
  headline: headline.nullable().optional(),
  description: description.nullable().optional(),
  callToAction: callToActionSchema.nullable().optional(),
});
export type SaveAdStepRequest = z.infer<typeof saveAdStepRequestSchema>;

// ---- Step 4: lead collection ---------------------------------------------------------------------------

export const LEAD_METHODS = ['instant_form', 'landing_page', 'whatsapp_chat'] as const;
export const leadMethodSchema = z.enum(LEAD_METHODS);
export type LeadMethod = z.infer<typeof leadMethodSchema>;

export const LEAD_METHOD_OPTIONS = Object.freeze([
  { value: 'instant_form', label: 'A form inside Facebook and Instagram' },
  { value: 'landing_page', label: 'A page on your website' },
  { value: 'whatsapp_chat', label: 'A WhatsApp chat' },
] as const satisfies readonly { value: LeadMethod; label: string }[]);

/** Names that never lead to a public website, whatever the reader's network says. */
const PRIVATE_NAMES =
  /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private|test|example|invalid|onion|arpa)$/i;

/**
 * A page anyone can open: http or https, a domain name (no IP address, no `localhost`), no user name or
 * password in it. That it opens is checked before the campaign is submitted (the checklist).
 */
export const landingPageUrlSchema = z
  .url({ protocol: /^https?$/, hostname: z.regexes.domain, error: 'Use a full web address' })
  .max(AD_STEP_LIMITS.landingPageUrlMax)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.username === '' && url.password === '' && !PRIVATE_NAMES.test(url.hostname);
      } catch {
        return false;
      }
    },
    { error: 'Use the address of a page that everyone can open' },
  );

export const leadCollectionStepDataSchema = z.strictObject({
  method: leadMethodSchema.nullable(),
  /** The chosen form; kept while another method is chosen. */
  leadForm: z
    .strictObject({
      id: uuid,
      name: z.string(),
      /** The Facebook Page the form belongs to: the ad is shown as this Page. */
      pageExternalId: metaId,
      /** Null for a form made in Meta's own tools: we do not know its link. */
      privacyPolicyUrl: z.string().nullable(),
    })
    .nullable(),
  landingPageUrl: z.string().nullable(),
});
export type LeadCollectionStepData = z.infer<typeof leadCollectionStepDataSchema>;

export const saveLeadCollectionStepRequestSchema = z.strictObject({
  method: leadMethodSchema.nullable().optional(),
  /** The ID of a form of GET …/lead-forms. */
  leadFormId: uuid.nullable().optional(),
  landingPageUrl: landingPageUrlSchema.nullable().optional(),
});
export type SaveLeadCollectionStepRequest = z.infer<typeof saveLeadCollectionStepRequestSchema>;

/** Every way to collect leads for the draft's goal, and whether it can be chosen now. */
export const leadMethodAvailabilitySchema = z.strictObject({
  method: leadMethodSchema,
  available: z.boolean(),
});

// ---- AI: ad copy ---------------------------------------------------------------------------------------

const languageSchema = z.enum(
  LANGUAGE_OPTIONS.map((option) => option.value) as [
    (typeof LANGUAGE_OPTIONS)[number]['value'],
    ...(typeof LANGUAGE_OPTIONS)[number]['value'][],
  ],
);
export type AdLanguage = z.infer<typeof languageSchema>;

export const AD_COPY_VARIANTS = 3;

export const writeAdCopyRequestSchema = z.strictObject({
  /** Default: the first language in the Business Brain, else English. */
  language: languageSchema.optional(),
  /** What the person wants the ad to say or stress, in their own words. */
  wish: z.string().trim().min(1).max(AD_STEP_LIMITS.aiWishMax).optional(),
});
export type WriteAdCopyRequest = z.infer<typeof writeAdCopyRequestSchema>;

export const adCopyVariantSchema = z.strictObject({
  primaryText: z.string(),
  headline: z.string(),
  callToAction: callToActionSchema,
  /** One line, in English: why this could work for this business. Show it with the variant (V1 plan 3.9). */
  why: z.string(),
});
export type AdCopyVariant = z.infer<typeof adCopyVariantSchema>;

export const adCopySchema = z.strictObject({
  language: languageSchema,
  variants: z.array(adCopyVariantSchema).length(AD_COPY_VARIANTS),
  credits: z.int().nonnegative(),
});
export type AdCopy = z.infer<typeof adCopySchema>;

// ---- AI: policy check ----------------------------------------------------------------------------------

/** From Meta's Advertising Standards (read 27 Dec 2026). */
export const AD_POLICY_TOPICS = [
  /** The text says or hints at something personal about the reader ("Are you diabetic?"). */
  'personal_attributes',
  /** Health or weight claims, or making the reader feel bad about their body. */
  'health_and_body',
  /** A result that cannot be promised, or a before-and-after claim. */
  'misleading_claim',
  /** Leaves out or favours people for who they are. */
  'discrimination',
  /** A product or service Facebook forbids or limits. */
  'restricted_product',
  /** Rude, shocking or insulting words, or odd use of capitals and symbols. */
  'language',
  /** A price, offer or promise about money that may mislead. */
  'financial_claim',
  'other',
] as const;

export const AD_TEXT_FIELDS = ['primary_text', 'headline', 'description', 'cards'] as const;

export const adPolicyFlagSchema = z.strictObject({
  topic: z.enum(AD_POLICY_TOPICS),
  /** Where the words are. */
  field: z.enum(AD_TEXT_FIELDS),
  /** The words it is about, copied from the ad. */
  quote: z.string(),
  /** Why Facebook might refuse it. */
  reason: z.string(),
  /** What to write instead. */
  suggestion: z.string(),
});
export type AdPolicyFlag = z.infer<typeof adPolicyFlagSchema>;

/** The last check of the ad's texts. `flags` empty: nothing found. Advice, never a decision. */
export const adPolicyCheckResultSchema = z.strictObject({
  checkedAt: isoDate,
  flags: z.array(adPolicyFlagSchema),
});
export type AdPolicyCheckResult = z.infer<typeof adPolicyCheckResultSchema>;
export const adPolicyCheckSchema = adPolicyCheckResultSchema.extend({
  credits: z.int().nonnegative(),
});
export type AdPolicyCheck = z.infer<typeof adPolicyCheckSchema>;

// ---- AI errors -----------------------------------------------------------------------------------------

/** `details.reason` on a 503 of the AI routes. The person can always write by hand. */
export const CAMPAIGN_AI_UNAVAILABLE_REASONS = [
  'ai_paused',
  'ai_unavailable',
  /** The AI answered twice in a way we could not use. Trying again may help. */
  'ai_answer_unusable',
] as const;

/** `details.reason` on a 409 of the AI routes (besides CAMPAIGN_DRAFT_CONFLICT_REASONS). */
export const CAMPAIGN_AI_CONFLICT_REASONS = ['brain_too_empty', 'no_ad_text'] as const;
