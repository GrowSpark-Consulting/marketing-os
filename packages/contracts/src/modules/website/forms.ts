/**
 * Forms on customer sites and their public endpoint (Week 4 plan day 27, decision D22 of that plan; review F1 to F11; D33).
 *
 * Team routes (base `/api/v1/businesses/{businessId}`; reading: everyone, changing: Owner, Admin, Editor):
 *
 * | Call                                 | Body or query                      | Answer                         |
 * | ------------------------------------ | ---------------------------------- | ------------------------------ |
 * | `GET /forms`                         | `cursor`, `limit`                  | `formListSchema`               |
 * | `POST /forms`                        | `createFormRequestSchema`; IK      | 201 `formSchema`               |
 * | `GET /forms/{formId}`                |                                    | `formSchema`                   |
 * | `PATCH /forms/{formId}`              | `updateFormRequestSchema`          | `formSchema`                   |
 * | `DELETE /forms/{formId}`             | `?version=`                        | 204; 409 `form_in_use`         |
 * | `GET /forms/{formId}/submissions`    | `cursor`, `limit`                  | `formSubmissionListSchema`     |
 *
 * A form change shows on the site at its next publish: the snapshot holds the form as it was then, and the public endpoint
 * checks answers and takes the consent wording from the form of the **live** version, never from the browser (F2).
 *
 * Public routes (no sign-in; base `/api/v1/public`). The business comes from the `Origin` of the request (the site's live
 * host, through the host map) and the form ID, never from the body (F1). An unknown host or a form of another business: 404.
 * CORS allows only the site's live domains, without credentials (F9).
 *
 * | Call                                       | Body                                | Answer                                  |
 * | ------------------------------------------ | ----------------------------------- | --------------------------------------- |
 * | `POST /forms/{formId}/start`               | none                                | `formStartResponseSchema`               |
 * | `POST /forms/{formId}/submissions`         | `publicFormSubmitRequestSchema`     | 202 `publicFormSubmitResponseSchema`    |
 *
 * - `start`: when the form is first shown or touched. The token is ours and signed: the fill time is measured with it (F7).
 * - Spam (honeypot filled, sent too fast, token missing or old) gets the same answer as a good submission and is stored with
 *   its spam reason only (F7). The answer never says whether the person was known (F8).
 * - Limits: 5 a minute per IP and form, 60 a minute per form (platform settings), 429 RATE_LIMITED (F5). Body at most 64 KB.
 * - 400 VALIDATION_ERROR with `details.fields` (`publicFormFieldErrorsSchema`): show each message by its field.
 *
 * Owner: Developer B.
 */
import { z } from 'zod';
import { apiListSchema } from '../../shared/api.js';
import { CONSENT_CHANNELS, consentChannelSchema } from '../../shared/contacts.js';
import { WEBSITE_FORM_CONTACT_FIELDS, WEBSITE_FORM_LIMITS } from '../../shared/website-leads.js';
import { lineText, multilineText } from './content.js';

const isoDate = z.iso.datetime({ offset: false });

export const FORM_FIELD_TYPES = [
  'text',
  'long_text',
  'phone',
  'email',
  'number',
  'choice',
  'date',
] as const;
export const formFieldTypeSchema = z.enum(FORM_FIELD_TYPES);
export type FormFieldType = z.infer<typeof formFieldTypeSchema>;

export const FORM_LIMITS = Object.freeze({
  fields: 20,
  choiceOptions: 20,
  formsPerBusiness: 50,
  /** The public request body. */
  bodyBytes: 64 * 1024,
  /** Faster than this from `start` to submit counts as spam. A platform setting; this is the default. */
  minFillSeconds: 3,
  /** A start token is good for this long. */
  startTokenHours: 24,
  answerMax: WEBSITE_FORM_LIMITS.valueMax,
});

/** The channels a form can ask consent for: one box each (F3). */
export const FORM_CONSENT_CHANNELS = CONSENT_CHANNELS;

/** A field's key: stable across edits, used in the public request. */
export const formFieldIdSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

export const formFieldSchema = z
  .strictObject({
    id: formFieldIdSchema,
    label: lineText(200).pipe(z.string().min(1)),
    type: formFieldTypeSchema,
    required: z.boolean(),
    placeholder: lineText(100).optional(),
    /** Only for `choice`. */
    options: z
      .array(lineText(100).pipe(z.string().min(1)))
      .max(FORM_LIMITS.choiceOptions)
      .optional(),
    /** Where the answer goes on the contact; null: kept in the timeline only. */
    contactField: z.enum(WEBSITE_FORM_CONTACT_FIELDS).nullable(),
    /** Only with `custom_field`: a text custom field of this business. */
    customFieldId: z.uuid().optional(),
  })
  .refine((f) => (f.type === 'choice') === (f.options !== undefined && f.options.length > 0), {
    error: 'A choice field needs options, and only a choice field has them.',
    path: ['options'],
  })
  .refine((f) => (f.contactField === 'custom_field') === (f.customFieldId !== undefined), {
    error: 'customFieldId goes with contactField "custom_field".',
    path: ['customFieldId'],
  });
export type FormField = z.infer<typeof formFieldSchema>;

const fieldList = z
  .array(formFieldSchema)
  .min(1)
  .max(FORM_LIMITS.fields)
  .refine((fields) => new Set(fields.map((f) => f.id)).size === fields.length, {
    error: 'Two fields have the same key.',
  })
  .refine(
    (fields) => {
      const targets = fields.flatMap((f) =>
        f.contactField === null ? [] : [f.customFieldId ?? f.contactField],
      );
      return new Set(targets).size === targets.length;
    },
    { error: 'Two fields go to the same contact field.' },
  )
  .refine(
    (fields) => fields.some((f) => f.contactField === 'phone' || f.contactField === 'email'),
    {
      error: 'Ask for a phone number or an email address, or no contact can be made.',
    },
  );

export const formSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  fields: z.array(formFieldSchema),
  /**
   * One box per channel, never ticked beforehand (F2, F3). The wording is the approved one (`formConsentText` of
   * `shared/consent-wording.ts`), set by the server with the business's name; the form builder only turns a channel on.
   */
  consents: z.array(z.strictObject({ channel: consentChannelSchema, wording: z.string() })),
  submitLabel: z.string(),
  /** Shown after sending: plain text (review "Suggestions"). */
  successMessage: z.string(),
  continueOnWhatsapp: z.strictObject({ message: z.string() }).nullable(),
  /** Goes up with every change; send it with the next one (409 `draft_changed`). */
  version: z.int().positive(),
  /** Pages that use it, in drafts or live versions. */
  usedOn: z.array(z.strictObject({ siteId: z.uuid(), pageId: z.uuid(), path: z.string() })),
  submissionCount: z.int().nonnegative(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type Form = z.infer<typeof formSchema>;

export const formListSchema = apiListSchema(formSchema);
export type FormList = z.infer<typeof formListSchema>;

const formBody = {
  name: lineText(100).pipe(z.string().min(1)),
  fields: fieldList,
  consentChannels: z
    .array(consentChannelSchema)
    .refine((channels) => new Set(channels).size === channels.length, {
      error: 'A channel is listed twice.',
    }),
  submitLabel: lineText(40).pipe(z.string().min(1)),
  successMessage: multilineText(300).pipe(z.string().min(1)),
  /** Needs the site's WhatsApp number to show. */
  continueOnWhatsapp: z
    .strictObject({ message: multilineText(300).pipe(z.string().min(1)) })
    .nullable(),
};

export const createFormRequestSchema = z.strictObject({
  ...formBody,
  submitLabel: formBody.submitLabel.default('Send'),
  consentChannels: formBody.consentChannels.default([]),
  continueOnWhatsapp: formBody.continueOnWhatsapp.default(null),
});
export type CreateFormRequest = z.input<typeof createFormRequestSchema>;

export const updateFormRequestSchema = z
  .strictObject({
    version: z.int().positive(),
    name: formBody.name.optional(),
    fields: formBody.fields.optional(),
    consentChannels: formBody.consentChannels.optional(),
    submitLabel: formBody.submitLabel.optional(),
    successMessage: formBody.successMessage.optional(),
    continueOnWhatsapp: formBody.continueOnWhatsapp.optional(),
  })
  .refine((body) => Object.keys(body).length > 1, { error: 'Change at least one thing.' });
export type UpdateFormRequest = z.input<typeof updateFormRequestSchema>;

/** 409 `details.reason` of the form routes, besides `draft_changed`. */
export const FORM_CONFLICT_REASONS = ['form_in_use', 'form_limit_reached'] as const;

// ---- Submissions (team) ----------------------------------------------------------------------------------------------

/** Why a submission was kept as spam. Never shown to the visitor. */
export const FORM_SPAM_REASONS = ['honeypot', 'too_fast', 'bad_token'] as const;

/**
 * One submission, for the team. The IP address and browser are not shown, and are cleared after 90 days (F11); the
 * answers go when the contact is erased.
 */
export const formSubmissionSchema = z.strictObject({
  id: z.uuid(),
  formId: z.uuid(),
  siteId: z.uuid(),
  pagePath: z.string(),
  answers: z.array(z.strictObject({ fieldId: z.string(), label: z.string(), value: z.string() })),
  consents: z.array(consentChannelSchema),
  /** `no_contact`: no usable phone or email. Spam makes no contact. */
  outcome: z.enum(['created', 'matched', 'no_contact', 'spam']),
  contactId: z.uuid().nullable(),
  spamReason: z.enum(FORM_SPAM_REASONS).nullable(),
  utm: z.strictObject({
    source: z.string().nullable(),
    medium: z.string().nullable(),
    campaign: z.string().nullable(),
    content: z.string().nullable(),
    term: z.string().nullable(),
  }),
  createdAt: isoDate,
});
export type FormSubmission = z.infer<typeof formSubmissionSchema>;

export const formSubmissionListSchema = apiListSchema(formSubmissionSchema);
export type FormSubmissionList = z.infer<typeof formSubmissionListSchema>;

// ---- Public endpoint -------------------------------------------------------------------------------------------------

export const formStartResponseSchema = z.strictObject({
  /** Send it back as `startToken`. Opaque. */
  token: z.string().min(1).max(500),
});

/**
 * What the visitor's browser sends. No business, no site, no consent wording: all of them come from our side (F1, F2).
 * Unknown fields, also unknown answer keys, are refused (F10).
 */
export const publicFormSubmitRequestSchema = z.strictObject({
  /** Made once per filled form, sent with every try (F6). */
  submissionId: z.uuid(),
  startToken: z.string().min(1).max(500),
  /**
   * `location.href` of the page. The server keeps only the path and the five `utm_*` values; the full address can hold
   * personal data and is never stored.
   */
  pageUrl: z.string().max(WEBSITE_FORM_LIMITS.pagePathMax),
  /** By field key. Checked against the live form's fields, types and `required`. */
  answers: z
    .record(formFieldIdSchema, z.string().max(FORM_LIMITS.answerMax))
    .refine((answers) => Object.keys(answers).length <= FORM_LIMITS.fields, {
      error: 'Too many answers.',
    }),
  /** The boxes the visitor ticked. Nothing ticked: `[]`; the form still sends. */
  consents: z
    .array(consentChannelSchema)
    .refine((channels) => new Set(channels).size === channels.length, {
      error: 'A channel is listed twice.',
    }),
  /** The hidden field people do not see. Anything in it: spam. */
  honeypot: z.string().max(500),
});
export type PublicFormSubmitRequest = z.infer<typeof publicFormSubmitRequestSchema>;

/** The only answer, also for spam and repeats (F7, F8). */
export const publicFormSubmitResponseSchema = z.strictObject({ status: z.literal('received') });

/** `details` of a 400 the visitor can fix: a message per field key, plain words. */
export const publicFormFieldErrorsSchema = z.strictObject({
  fields: z.record(z.string(), z.string()),
});
