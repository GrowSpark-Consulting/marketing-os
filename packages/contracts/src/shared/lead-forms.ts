/**
 * Meta instant (lead) forms and the lead inbox (Week 3 plan day 16; V1 plan 3.1 step 4 and step 6,
 * "Meta instant form builder" and "Lead inbox" P0; D23 "Day 16 results"). Contract first, for
 * Developer B's lead form builder and leads inbox screens.
 *
 * Base: /api/v1/businesses/{businessId}
 * GET    …/lead-forms               ?cursor&limit&pageId&origin  → leadFormListSchema   (any member)
 * POST   …/lead-forms               createLeadFormRequestSchema → 201 leadFormSchema    (Owner, Admin, Editor: drafts.write)
 * GET    …/lead-forms/{formId}                                  → leadFormSchema       (any member)
 * POST   …/lead-forms/refresh       refreshLeadFormsRequestSchema → leadFormListSchema (Owner, Admin, Editor)
 * GET    …/leads                    ?cursor&limit&formId&metaCampaignId&contactOutcome&from&to → leadListSchema (any member)
 * GET    …/leads/{leadId}                                       → leadSchema           (any member)
 * POST   …/connections/meta/pages/{assetId}/lead-webhook        → pageAssetSchema      (Owner, Admin: business.settings)
 * DELETE …/connections/meta/pages/{assetId}/lead-webhook        → pageAssetSchema      (Owner, Admin)
 *
 * Lead forms
 * - Created on the business's Facebook Page through Meta (synchronous; Meta's error text is never
 *   passed through). The Page must be a selected, usable Page of the business's connection, with a
 *   Page token (409 `connection_not_active`, `page_not_selected`, `page_token_missing`).
 * - Standard questions (full name, phone, email, city) map to the contact's fields; custom questions
 *   go to the contact's timeline, or to a text custom field when `customFieldId` is set. A form needs
 *   a phone or an email question (a contact needs one, D19).
 * - Consent (V1 plan 9.1, D19): optional checkboxes, one per channel, with the exact wording shown.
 *   Consent is recorded only when the person ticks the box for that channel. A phone number alone is
 *   NOT WhatsApp consent and an email alone is NOT email consent.
 * - Meta requires a privacy policy link on every form (https). Day 17: leave `privacyPolicy` out to use
 *   the Business Brain's accepted "Privacy policy page" (field `links.privacyPolicy`; the website scan
 *   suggests it). With neither: 400, issue `privacy_policy_required` on `privacyPolicy`.
 * - The form is shown only to people the ad targets (never shared organically).
 * - `refresh` reads the forms already on a Page (made in Meta's own tools) into our list
 *   (`origin: 'meta'`). Their consent checkboxes are not ours, so they never record consent.
 * - Forms are never deleted (Meta does not allow it); Meta's `archived` forms show as such.
 *
 * Lead inbox
 * - Every lead from a Meta instant form, newest first, with its form, Meta campaign IDs and the
 *   contact it created or matched. A lead arrives by Meta's webhook within seconds; a check every
 *   15 minutes catches any the webhook missed (`via: 'safety_net'`). The same lead never appears
 *   twice.
 * - `answers` are the form answers from Meta, kept 30 days (Week 3 plan D18), then null (`answersKeptUntil`
 *   passed). The contact and its timeline keep what the form collected.
 * - Erasing a contact ("delete my data") removes its leads too.
 *
 * Lead webhook on a Page (`leadWebhookStatus` on the Page asset, connections.ts)
 * - POST subscribes the Page to Marketing OS's lead webhook (`subscribed`). One Page can send its
 *   leads to ONE business on this server: a Page already subscribed by another business is 409
 *   `page_already_linked` (leads are personal data and never go to two businesses). With the forwarder on
 *   (day 22, D23) a Page linked on another Marketing OS server is 409 `page_already_linked_elsewhere`. Meta refusing is
 *   `failed` with `leadWebhookFailure`; retry with POST.
 * - DELETE unsubscribes (`not_subscribed`). Deselecting the Page, disconnecting, and Meta's
 *   deauthorise or data-deletion callbacks unsubscribe too.
 *
 * Idempotency-Key (D15) on POST …/lead-forms.
 * Errors: 400 VALIDATION_ERROR (LEAD_FORM_ISSUE_CODES), 401, 403, 404 (another business, rule 4),
 * 409 CONFLICT (LEAD_FORM_CONFLICT_REASONS, LEAD_FORWARDER_CONFLICT_REASONS and META_CONFLICT_REASONS), 503 SERVICE_UNAVAILABLE
 * (META_UNAVAILABLE_REASONS).
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { e164PhoneSchema } from './brain.js';
import { META_LEAD_VIAS } from './events.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });
const metaId = z.string().regex(/^\d{1,32}$/);
const httpsUrl = z
  .url({ protocol: /^https$/, hostname: z.regexes.domain })
  .max(2000)
  .describe('An https address');

// ---- Vocabulary ----------------------------------------------------------------------------------------

/**
 * Form languages: Meta's instant-form locales (Page leadgen_forms `locale`, Graph API v27.0). The
 * standard questions are shown in this language. Of Indian languages Meta offers Hindi only.
 */
export const LEAD_FORM_LOCALES = [
  'en_US',
  'en_GB',
  'hi_IN',
  'ar_AR',
  'cs_CZ',
  'da_DK',
  'de_DE',
  'el_GR',
  'es_ES',
  'es_LA',
  'fi_FI',
  'fr_FR',
  'he_IL',
  'hu_HU',
  'id_ID',
  'it_IT',
  'ja_JP',
  'ko_KR',
  'nb_NO',
  'nl_NL',
  'pl_PL',
  'pt_BR',
  'pt_PT',
  'ro_RO',
  'ru_RU',
  'sv_SE',
  'th_TH',
  'tr_TR',
  'vi_VN',
  'zh_CN',
  'zh_HK',
  'zh_TW',
] as const;
export const leadFormLocaleSchema = z.enum(LEAD_FORM_LOCALES);

/** Standard questions and the contact field each fills. */
export const LEAD_FORM_STANDARD_QUESTIONS = ['full_name', 'phone', 'email', 'city'] as const;
export const LEAD_FORM_QUESTION_TYPES = [...LEAD_FORM_STANDARD_QUESTIONS, 'custom'] as const;
export const leadFormQuestionTypeSchema = z.enum(LEAD_FORM_QUESTION_TYPES);

/** Where an answer goes on the contact. `timeline`: only the contact's timeline. */
export const LEAD_FORM_CONTACT_FIELDS = [
  'name',
  'phone',
  'email',
  'city',
  'custom_field',
  'timeline',
] as const;

/** Meta's form status, lower-cased. Forms cannot be deleted on Meta, only archived. */
export const LEAD_FORM_STATUSES = ['active', 'archived', 'draft', 'deleted', 'unknown'] as const;

/** `marketing_os`: built here; `meta`: found on the Page by `refresh` (made in Meta's tools). */
export const LEAD_FORM_ORIGINS = ['marketing_os', 'meta'] as const;

/** Thank-you screen button. `view_website` needs `websiteUrl`; `call_business` needs `phone`. */
export const LEAD_FORM_BUTTONS = ['view_website', 'call_business', 'none'] as const;

export const LEAD_FORM_LIMITS = Object.freeze({
  nameMax: 200,
  questionsMax: 15,
  labelMax: 80,
  optionsMin: 2,
  optionsMax: 10,
  optionMax: 50,
  consentTextMin: 5,
  consentTextMax: 500,
  consentIntroMax: 1000,
  /** Meta: privacy_policy.link_text at most 70 characters. */
  privacyLinkTextMax: 70,
  thankYouTitleMax: 60,
  thankYouBodyMax: 500,
  buttonTextMax: 30,
});

/**
 * Shown above the consent checkboxes when the request gives no `consent.intro` (draft wording, Raja
 * to confirm; data, not code).
 */
export const LEAD_FORM_DEFAULT_CONSENT_INTRO =
  'Choose how we may contact you about offers and updates. You can stop at any time.';

// ---- Questions -----------------------------------------------------------------------------------------

const standardQuestionSchema = z.strictObject({
  type: z.enum(LEAD_FORM_STANDARD_QUESTIONS),
});

const customQuestionSchema = z.strictObject({
  type: z.literal('custom'),
  /** The question as shown. */
  label: z.string().trim().min(1).max(LEAD_FORM_LIMITS.labelMax),
  /** Multiple choice; omit for a free-text answer. */
  options: z
    .array(z.string().trim().min(1).max(LEAD_FORM_LIMITS.optionMax))
    .min(LEAD_FORM_LIMITS.optionsMin)
    .max(LEAD_FORM_LIMITS.optionsMax)
    .optional(),
  /** A text custom contact field (contacts/fields) to fill with the answer. */
  customFieldId: uuid.optional(),
});

export const leadFormQuestionInputSchema = z.discriminatedUnion('type', [
  standardQuestionSchema,
  customQuestionSchema,
]);
export type LeadFormQuestionInput = z.infer<typeof leadFormQuestionInputSchema>;

export const leadFormQuestionSchema = z.strictObject({
  /** The key Meta returns the answer under. */
  key: z.string(),
  type: leadFormQuestionTypeSchema,
  /** Custom questions: the question; standard ones: null (Meta words them in the form's language). */
  label: z.string().nullable(),
  options: z.array(z.string()).nullable(),
  contactField: z.enum(LEAD_FORM_CONTACT_FIELDS),
  customFieldId: uuid.nullable(),
});
export type LeadFormQuestion = z.infer<typeof leadFormQuestionSchema>;

// ---- Consent, privacy, thank-you -----------------------------------------------------------------------

const consentTextSchema = z.strictObject({
  /** The exact checkbox wording; recorded as the consent proof when ticked. Approved text: `formConsentText`. */
  text: z.string().trim().min(LEAD_FORM_LIMITS.consentTextMin).max(LEAD_FORM_LIMITS.consentTextMax),
});

export const leadFormConsentInputSchema = z
  .strictObject({
    /** Shown above the checkboxes. Default LEAD_FORM_DEFAULT_CONSENT_INTRO. */
    intro: z.string().trim().min(1).max(LEAD_FORM_LIMITS.consentIntroMax).optional(),
    whatsapp: consentTextSchema.optional(),
    email: consentTextSchema.optional(),
  })
  .refine((c) => c.whatsapp !== undefined || c.email !== undefined, {
    error: 'Add a WhatsApp or an email consent question, or leave consent out',
  });

export const leadFormConsentSchema = z.strictObject({
  intro: z.string(),
  /** The exact wording of the WhatsApp checkbox; null when the form does not ask. */
  whatsapp: z.strictObject({ text: z.string() }).nullable(),
  email: z.strictObject({ text: z.string() }).nullable(),
});

export const leadFormPrivacyPolicySchema = z.strictObject({
  /** Required by Meta on every instant form: the business's privacy policy page. */
  url: httpsUrl,
  /** The link's text. Default "Privacy policy". */
  linkText: z.string().trim().min(1).max(LEAD_FORM_LIMITS.privacyLinkTextMax).optional(),
});

export const leadFormThankYouInputSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(LEAD_FORM_LIMITS.thankYouTitleMax),
    body: z.string().trim().min(1).max(LEAD_FORM_LIMITS.thankYouBodyMax).optional(),
    button: z.enum(LEAD_FORM_BUTTONS).default('none'),
    buttonText: z.string().trim().min(1).max(LEAD_FORM_LIMITS.buttonTextMax).optional(),
    websiteUrl: httpsUrl.optional(),
    phone: e164PhoneSchema.optional(),
  })
  .refine((t) => t.button !== 'view_website' || t.websiteUrl !== undefined, {
    error: 'A "view website" button needs websiteUrl',
    path: ['websiteUrl'],
  })
  .refine((t) => t.button !== 'call_business' || t.phone !== undefined, {
    error: 'A "call us" button needs phone (E.164)',
    path: ['phone'],
  });

export const leadFormThankYouSchema = z.strictObject({
  title: z.string(),
  body: z.string().nullable(),
  button: z.enum(LEAD_FORM_BUTTONS),
  buttonText: z.string().nullable(),
  websiteUrl: z.string().nullable(),
  phone: z.string().nullable(),
});

// ---- Forms ---------------------------------------------------------------------------------------------

export const leadFormSchema = z.strictObject({
  id: uuid,
  /** Meta's form ID. */
  metaFormId: metaId,
  /** The Facebook Page the form is on. `assetId` is null once the Page is no longer connected. */
  page: z.strictObject({
    assetId: uuid.nullable(),
    externalId: metaId,
    name: z.string().nullable(),
  }),
  name: z.string(),
  status: z.enum(LEAD_FORM_STATUSES),
  origin: z.enum(LEAD_FORM_ORIGINS),
  locale: leadFormLocaleSchema.nullable(),
  questions: z.array(leadFormQuestionSchema),
  /** Null for a form without consent questions, and always for `origin: 'meta'`. */
  consent: leadFormConsentSchema.nullable(),
  privacyPolicy: z.strictObject({ url: z.string(), linkText: z.string() }).nullable(),
  thankYou: leadFormThankYouSchema.nullable(),
  /** Leads Marketing OS received from this form. */
  leadsCount: z.int().nonnegative(),
  lastLeadAt: isoDate.nullable(),
  createdBy: activityActorSchema,
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type LeadForm = z.infer<typeof leadFormSchema>;
export const leadFormListSchema = apiListSchema(leadFormSchema);

const hasContactQuestion = (questions: readonly LeadFormQuestionInput[]) =>
  questions.some((q) => q.type === 'phone' || q.type === 'email');

export const createLeadFormRequestSchema = z.strictObject({
  /** Our asset ID of a selected, usable Page (connections/meta/assets). */
  pageId: uuid,
  name: z.string().trim().min(1).max(LEAD_FORM_LIMITS.nameMax),
  locale: leadFormLocaleSchema.default('en_US'),
  questions: z
    .array(leadFormQuestionInputSchema)
    .min(1)
    .max(LEAD_FORM_LIMITS.questionsMax)
    .refine(hasContactQuestion, { error: 'Ask for a phone number or an email' })
    .refine(
      (qs) => {
        const standard = qs.filter((q) => q.type !== 'custom').map((q) => q.type);
        return new Set(standard).size === standard.length;
      },
      { error: 'Each standard question once' },
    ),
  consent: leadFormConsentInputSchema.optional(),
  /** Optional since day 17: left out, the Brain's accepted `links.privacyPolicy` is used. */
  privacyPolicy: leadFormPrivacyPolicySchema.optional(),
  thankYou: leadFormThankYouInputSchema,
});
export type CreateLeadFormRequest = z.infer<typeof createLeadFormRequestSchema>;

/** `details.issues[].code` on a 400 for a form (beyond Zod's own). */
export const LEAD_FORM_ISSUE_CODES = [
  /** `customFieldId` is not an active text custom field of this business. */
  'unknown_custom_field',
  /** No `privacyPolicy` in the request and none accepted in the Business Brain (on `privacyPolicy`). */
  'privacy_policy_required',
  /** Meta refused the form as invalid (a question, a link or the wording); fix and retry. */
  'meta_rejected_form',
] as const;

export const refreshLeadFormsRequestSchema = z.strictObject({
  /** Our asset ID of a selected Page. */
  pageId: uuid,
});

export const listLeadFormsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
  /** Our asset ID of the Page. */
  pageId: uuid.optional(),
  origin: z.enum(LEAD_FORM_ORIGINS).optional(),
});

export const LEAD_FORM_CONFLICT_REASONS = [
  /** The Page is not in the business's selection (select it first, Owner + recent sign-in). */
  'page_not_selected',
  /** Marketing OS has no Page token for this Page yet (Refresh the assets; check the Page role). */
  'page_token_missing',
  /** Another business on this server already receives this Page's leads. */
  'page_already_linked',
] as const;

/** 409 when leads are turned on for a Page (day 22, only where the forwarder is on, D23). Show `message`. */
export const LEAD_FORWARDER_CONFLICT_REASONS = [
  /** Another Marketing OS server already receives this Page's leads. */
  'page_already_linked_elsewhere',
] as const;

// ---- Leads ---------------------------------------------------------------------------------------------

/** What the lead did to contacts. `no_contact`: no valid phone or email in the answers. */
export const LEAD_CONTACT_OUTCOMES = ['created', 'matched', 'no_contact'] as const;

export const leadAnswerSchema = z.strictObject({
  /** The question (custom: its label; standard: our type name). */
  question: z.string(),
  answer: z.string(),
});

export const leadSchema = z.strictObject({
  id: uuid,
  metaLeadId: metaId,
  /** When the person sent the form (Meta's time). */
  submittedAt: isoDate,
  /** When Marketing OS received it. */
  receivedAt: isoDate,
  via: z.enum(META_LEAD_VIAS),
  contactOutcome: z.enum(LEAD_CONTACT_OUTCOMES),
  /** The contact as it is now; null for `no_contact`. */
  contact: z
    .strictObject({
      id: uuid,
      name: z.string().nullable(),
      phone: z.string().nullable(),
      email: z.string().nullable(),
    })
    .nullable(),
  form: z.strictObject({ id: uuid.nullable(), metaFormId: metaId, name: z.string().nullable() }),
  pageExternalId: metaId,
  /** Meta's IDs of the ad that brought the lead; null for an organic lead. Names come with day 17+. */
  source: z.strictObject({
    metaCampaignId: metaId.nullable(),
    metaAdsetId: metaId.nullable(),
    metaAdId: metaId.nullable(),
    isOrganic: z.boolean(),
  }),
  /** Consent this lead gave by ticking a box (exact wording on the contact's consent history). */
  consentGiven: z.strictObject({ whatsapp: z.boolean(), email: z.boolean() }),
  /** The form answers, kept 30 days; null afterwards. */
  answers: z.array(leadAnswerSchema).nullable(),
  answersKeptUntil: isoDate.nullable(),
});
export type Lead = z.infer<typeof leadSchema>;
export const leadListSchema = apiListSchema(leadSchema);

export const listLeadsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
  formId: uuid.optional(),
  metaCampaignId: metaId.optional(),
  contactOutcome: z.enum(LEAD_CONTACT_OUTCOMES).optional(),
  /** Received at or after (UTC ISO, no offset). */
  from: isoDate.optional(),
  /** Received before. */
  to: isoDate.optional(),
});
