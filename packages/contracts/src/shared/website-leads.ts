/**
 * One submission of a form on a customer website, as the website module hands it to
 * `contacts.fromWebsiteForm` (@marketing-os/gateway; D33). Not an HTTP contract: the public endpoint has its own
 * and builds this on the server. How to call it: docs/api/week-4-contract-answers.md, "Days 23 to 27".
 *
 * The business is never in here: it is the one of the execution context, which the endpoint sets from the host
 * the form was sent on. A `businessId` in the input is refused, as is any other unknown field.
 */
import { z } from 'zod';
import { consentChannelSchema } from './contacts.js';

/** Where an answer goes on the contact. Everything else is kept in the timeline only. */
export const WEBSITE_FORM_CONTACT_FIELDS = [
  'name',
  'phone',
  'email',
  'city',
  'custom_field',
] as const;
export const websiteFormContactFieldSchema = z.enum(WEBSITE_FORM_CONTACT_FIELDS);
export type WebsiteFormContactField = z.infer<typeof websiteFormContactFieldSchema>;

export const WEBSITE_FORM_LIMITS = {
  fields: 50,
  labelMax: 500,
  valueMax: 5000,
  pagePathMax: 2000,
  wordingMax: 1000,
} as const;

/** Tags of the page's address, as they came. Longer ones are cut, never refused: a lead is worth more. */
export const websiteFormUtmSchema = z.strictObject({
  source: z.string().nullish(),
  medium: z.string().nullish(),
  /** `utm_campaign`: links the lead to the campaign when it is an ID of this business's own campaign. */
  campaign: z.string().nullish(),
  /** `utm_content`: the same for the ad. */
  content: z.string().nullish(),
  term: z.string().nullish(),
});

const distinct = (values: readonly unknown[]) => new Set(values).size === values.length;

export const websiteFormSubmissionSchema = z.strictObject({
  /** Your submission's ID: the same one again returns the first result and writes nothing. */
  submissionId: z.uuid(),
  siteId: z.uuid(),
  formId: z.uuid(),
  /** Shown in the contact's timeline. */
  formName: z.string().trim().min(1).max(200),
  /** `/offers/check-up`: without query and fragment. */
  pagePath: z
    .string()
    .max(WEBSITE_FORM_LIMITS.pagePathMax)
    .regex(/^\/[^?#]*$/, 'A path that starts with "/", without "?" and "#".'),
  fields: z
    .array(
      z
        .strictObject({
          /** The question as the visitor saw it. */
          label: z.string().min(1).max(WEBSITE_FORM_LIMITS.labelMax),
          value: z.string().max(WEBSITE_FORM_LIMITS.valueMax),
          contactField: websiteFormContactFieldSchema.nullable(),
          /** Only with `custom_field`: an active text field of the business; another one is skipped. */
          customFieldId: z.uuid().optional(),
        })
        .refine((f) => (f.contactField === 'custom_field') === (f.customFieldId !== undefined), {
          message: 'customFieldId goes with contactField "custom_field".',
          path: ['customFieldId'],
        }),
    )
    .max(WEBSITE_FORM_LIMITS.fields)
    .refine(
      (fields) =>
        distinct(
          fields.flatMap((f) =>
            f.contactField === null ? [] : [f.customFieldId ?? f.contactField],
          ),
        ),
      { message: 'Two answers for the same contact field.' },
    ),
  /**
   * Only the boxes the visitor ticked, with the exact wording of the published form (never what the browser
   * sent). An empty list: no consent. A phone number or an email address is never consent.
   */
  consents: z
    .array(
      z.strictObject({
        channel: consentChannelSchema,
        wording: z
          .string()
          .max(WEBSITE_FORM_LIMITS.wordingMax)
          .refine((text) => text.trim() !== '', 'The wording is empty.'),
      }),
    )
    .refine((consents) => distinct(consents.map((c) => c.channel)), {
      message: 'One consent per channel.',
    }),
  utm: websiteFormUtmSchema.nullish(),
  /** Kept with the consent as proof; without a consent they are not stored here. */
  ip: z.union([z.ipv4(), z.ipv6()]).nullable(),
  userAgent: z.string().nullable(),
});
export type WebsiteFormSubmission = z.input<typeof websiteFormSubmissionSchema>;

/** `no_contact`: no usable phone or email, so no contact, no timeline entry and no `lead.received`. */
export const WEBSITE_FORM_OUTCOMES = ['created', 'matched', 'no_contact'] as const;
export type WebsiteFormOutcome = (typeof WEBSITE_FORM_OUTCOMES)[number];
