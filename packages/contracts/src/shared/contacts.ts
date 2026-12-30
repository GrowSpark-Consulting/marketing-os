/**
 * Contacts: the one shared contact record (V1 plan 9.1–9.2; Week 2 plan day 11; D19). Requested by
 * Developer B (apps/web/docs/contract-requests/contacts.md).
 *
 * Base: /api/v1/businesses/{businessId}/contacts
 * GET    …/contacts                    listContactsQuerySchema → contactListSchema        (any member)
 * POST   …/contacts                    createContactRequestSchema → 201 contactSchema     (Owner, Admin, Editor)
 * GET    …/contacts/{contactId}                                → contactSchema           (any member)
 * PATCH  …/contacts/{contactId}        updateContactRequestSchema → contactSchema         (Owner, Admin, Editor)
 * DELETE …/contacts/{contactId}                                → 204 soft delete         (contacts.delete: Owner, Admin)
 * POST   …/contacts/{contactId}/restore                        → contactSchema (30 days) (contacts.delete: Owner, Admin)
 * POST   …/contacts/{contactId}/erase                          → 202 { jobId }           (Owner + recent sign-in: "delete my data")
 * PUT    …/contacts/{contactId}/lead-status  setLeadStatusRequestSchema → contactSchema   (Owner, Admin, Editor)
 * GET    …/contacts/{contactId}/timeline  ?cursor&limit        → contactTimelineSchema   (any member)
 * POST   …/contacts/{contactId}/notes   addContactNoteRequestSchema → 201 timeline event (Owner, Admin, Editor)
 * GET    …/contacts/{contactId}/consents  ?cursor&limit&channel → consentHistorySchema   (any member)
 * POST   …/contacts/{contactId}/consents  recordConsentRequestSchema → 201 consentRecordSchema (Owner, Admin, Editor)
 * GET    …/contacts/tags               ?cursor&limit&q         → contactTagListSchema    (any member)
 * PATCH  …/contacts/tags/{tagId}       renameTagRequestSchema  → contactTagSchema        (Owner, Admin)
 * DELETE …/contacts/tags/{tagId}                               → 204 (removed from every contact) (Owner, Admin)
 * GET    …/contacts/fields                                     → customFieldListSchema   (any member)
 * POST   …/contacts/fields             createCustomFieldRequestSchema → 201 customFieldSchema (Owner, Admin)
 * PATCH  …/contacts/fields/{fieldId}   updateCustomFieldRequestSchema → customFieldSchema (Owner, Admin)
 * DELETE …/contacts/fields/{fieldId}                           → 204 (archived)          (Owner, Admin)
 * GET    …/contacts/duplicates         ?cursor&limit&status    → duplicateListSchema     (any member)
 * GET    …/contacts/duplicates/count                           → duplicateCountSchema    (any member)
 * POST   …/contacts/duplicates/{duplicateId}/dismiss           → duplicateSchema ("not a duplicate") (Owner, Admin, Editor)
 *
 * Clean data on the way in: phone numbers are normalised to E.164 (default region: the business's
 * country, India first); emails are trimmed and lower-cased. A value that cannot be normalised is
 * 400 VALIDATION_ERROR with the issue on ['phone'] (code `invalid_phone`) or ['email'].
 *
 * A contact needs a phone or an email (or both). Deleted contacts and another business's contacts
 * are 404 (CLAUDE.md rule 4). Every write adds a timeline event and an activity entry; AI writes
 * carry a reason. Nothing is ever merged automatically: a contact with the same normalised phone or
 * email as another one gets a duplicate flag for review (`hasOpenDuplicate` is already true in the
 * save response). Merging comes later.
 *
 * Lead status (V1 plan 9.2): new → contacted → customer (with value) → lost, any order. Customer
 * needs `customerValue` in the business currency (0 allowed); the value is kept only while the
 * status is customer (the timeline keeps the history).
 *
 * Consent per channel (WhatsApp, email; SMS later): the latest record per channel is on the contact;
 * the history is on …/consents. The latest record is the one recorded last. No record means no
 * consent: messages on that channel are not sent. Every sender uses the gateway's
 * `consent.filterEligible(contactIds, channel)` (allowed / excluded with a reason: not_found,
 * no_phone, no_email, no_consent, withdrawn); an action goes on with the allowed contacts and is
 * refused (409 `no_eligible_recipients`) only when nobody is allowed. A member can record consent or
 * a withdrawal by hand (`source: manual`, IP address not recorded) with the exact wording or what
 * the person said.
 *
 * Idempotency-Key (D15) on: POST …/contacts, …/notes, …/consents, …/erase, …/restore and
 * …/dismiss.
 * Errors: 400, 401, 403 (role), 404, 409 CONFLICT (CONTACT_CONFLICT_REASONS), 503.
 */
import { z } from 'zod';
import { emailSchema } from './accounts.js';
import { activityActionSchema, activityActorSchema } from './activity.js';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { e164PhoneSchema } from './brain.js';
import { contactTouchSchema } from './contact-touches.js';
import { calendarDateSchema, moneySchema } from './money.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

export const CONTACT_CONFLICT_REASONS = [
  /** 50 active custom fields already (D19). */
  'custom_field_limit_reached',
  'custom_field_name_taken',
  /** Removing a choice that contacts still use. */
  'choice_in_use',
  'tag_name_taken',
  'restore_window_passed',
  /** Dismiss on a flag that is already dismissed is fine (200); this is for a resolved/merged one. */
  'duplicate_not_open',
] as const;

// ---- Vocabulary ----------------------------------------------------------------------------------------

/** Where a contact came from. Later modules add `whatsapp` and `email` inbound contacts. */
export const CONTACT_SOURCES = [
  'manual',
  'import',
  'form',
  'ad_lead',
  'whatsapp',
  'email',
] as const;
export const contactSourceSchema = z.enum(CONTACT_SOURCES);
export type ContactSource = z.infer<typeof contactSourceSchema>;

export const LEAD_STATUSES = ['new', 'contacted', 'customer', 'lost'] as const;
export const leadStatusSchema = z.enum(LEAD_STATUSES);
export type LeadStatus = z.infer<typeof leadStatusSchema>;

/** SMS is added in V2 (additive). */
export const CONSENT_CHANNELS = ['whatsapp', 'email'] as const;
export const consentChannelSchema = z.enum(CONSENT_CHANNELS);
export type ConsentChannel = z.infer<typeof consentChannelSchema>;

export const CONSENT_STATUSES = ['granted', 'withdrawn'] as const;
export const CONSENT_SOURCES = ['form', 'import', 'manual', 'ad_lead'] as const;

/** Most active custom field definitions per business (D19; Week 2 plan D13). */
export const CUSTOM_FIELD_LIMIT = 50;
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'single_choice'] as const;
export const customFieldTypeSchema = z.enum(CUSTOM_FIELD_TYPES);

export const CONTACT_LIMITS = Object.freeze({
  nameMax: 200,
  cityMax: 100,
  tagsPerContact: 20,
  tagMax: 50,
  noteMax: 2000,
  customTextMax: 500,
  choicesPerField: 50,
  choiceLabelMax: 50,
  fieldLabelMax: 50,
});

/** A phone as typed (`98765 43210`, `+91 98765-43210`): the server normalises it to E.164. */
export const phoneInputSchema = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[+0-9 ().-]+$/, { error: 'Use digits, spaces and + ( ) - . only' });

const tagName = z.string().trim().min(1).max(CONTACT_LIMITS.tagMax);

// ---- Consent ---------------------------------------------------------------------------------------------

export const consentRecordSchema = z.strictObject({
  id: uuid,
  channel: consentChannelSchema,
  status: z.enum(CONSENT_STATUSES),
  source: z.enum(CONSENT_SOURCES),
  /** Week 5: given on this channel (`source` is then `manual`). Absent otherwise. */
  via: z.enum(['whatsapp', 'email']).optional(),
  /** The exact wording shown (form, ad lead), the import's consent basis, or what the person said. */
  wording: z.string().nullable(),
  /** Form or ad lead: the IP address when known. */
  ipAddress: z.string().nullable(),
  recordedAt: isoDate,
  recordedBy: activityActorSchema,
});
export type ConsentRecord = z.infer<typeof consentRecordSchema>;

export const recordConsentRequestSchema = z.strictObject({
  channel: consentChannelSchema,
  status: z.enum(CONSENT_STATUSES),
  /** Required: how and when the person agreed or asked to stop (e.g. "Agreed on a call, 18 Dec"). */
  wording: z.string().trim().min(5).max(500),
});
export type RecordConsentRequest = z.infer<typeof recordConsentRequestSchema>;

export const consentHistorySchema = apiListSchema(consentRecordSchema);
export const listConsentsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
  channel: consentChannelSchema.optional(),
});

// ---- Custom fields -------------------------------------------------------------------------------------

export const customFieldChoiceSchema = z.strictObject({
  id: uuid,
  label: z.string(),
});

export const customFieldSchema = z.strictObject({
  id: uuid,
  label: z.string(),
  type: customFieldTypeSchema,
  /** single_choice only; empty otherwise. */
  choices: z.array(customFieldChoiceSchema),
  /** Display order. */
  position: z.int().nonnegative(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type CustomField = z.infer<typeof customFieldSchema>;
/** Every active field, by position (at most 50: not paginated). */
export const customFieldListSchema = z.strictObject({ data: z.array(customFieldSchema) });

const choiceLabel = z.string().trim().min(1).max(CONTACT_LIMITS.choiceLabelMax);
const uniqueLabels = (labels: string[]) =>
  new Set(labels.map((label) => label.toLowerCase())).size === labels.length;

export const createCustomFieldRequestSchema = z
  .strictObject({
    label: z.string().trim().min(1).max(CONTACT_LIMITS.fieldLabelMax),
    type: customFieldTypeSchema,
    /** single_choice: 1–50 labels (each gets an ID). Not allowed for other types. */
    choices: z
      .array(choiceLabel)
      .min(1)
      .max(CONTACT_LIMITS.choicesPerField)
      .refine(uniqueLabels, {
        error: 'Each choice once',
      })
      .optional(),
  })
  .refine((body) => (body.type === 'single_choice') === (body.choices !== undefined), {
    error: 'Choices go with single_choice fields only, and they need at least one',
    path: ['choices'],
  });
export type CreateCustomFieldRequest = z.infer<typeof createCustomFieldRequestSchema>;

/**
 * Rename, reorder, or change the choices (single_choice). The type never changes. `choices` is the
 * full new list: keep a choice by sending its `id` (with a new label to rename it), add one without
 * an `id`. Removing a choice that contacts still use is 409 `choice_in_use`.
 */
export const updateCustomFieldRequestSchema = z
  .strictObject({
    label: z.string().trim().min(1).max(CONTACT_LIMITS.fieldLabelMax).optional(),
    position: z.int().nonnegative().optional(),
    choices: z
      .array(z.strictObject({ id: uuid.optional(), label: choiceLabel }))
      .min(1)
      .max(CONTACT_LIMITS.choicesPerField)
      .refine((choices) => uniqueLabels(choices.map((choice) => choice.label)), {
        error: 'Each choice once',
      })
      .optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { error: 'Send at least one field to change' });

/**
 * Values by field ID. text: string (≤ 500); number: a JSON number; date: `YYYY-MM-DD`;
 * single_choice: the choice ID. `null` clears the value. The server checks each value against its
 * field's type (400 on ['customFields', fieldId]). Values of an archived field are kept but hidden.
 */
export const customFieldValuesSchema = z.record(
  uuid,
  z.union([z.string().max(CONTACT_LIMITS.customTextMax), z.number(), z.null()]),
);

// ---- Tags ----------------------------------------------------------------------------------------------

export const contactTagSchema = z.strictObject({
  id: uuid,
  name: z.string(),
  /** Active contacts with this tag. */
  contactCount: z.int().nonnegative(),
  createdAt: isoDate,
});
export type ContactTag = z.infer<typeof contactTagSchema>;
export const contactTagListSchema = apiListSchema(contactTagSchema);
/** Alphabetical. `q` filters by name (starts with, case-insensitive). */
export const listContactTagsQuerySchema = paginationQuerySchema.extend({
  cursor: z.string().min(1).optional(),
  q: z.string().trim().min(1).max(CONTACT_LIMITS.tagMax).optional(),
});
export const renameTagRequestSchema = z.strictObject({ name: tagName });

// ---- Contacts --------------------------------------------------------------------------------------------

const contactCore = {
  id: uuid,
  name: z.string().nullable(),
  phone: e164PhoneSchema.nullable(),
  email: z.string().nullable(),
  city: z.string().nullable(),
  source: contactSourceSchema,
  leadStatus: leadStatusSchema,
  /** Only while leadStatus is customer. */
  customerValue: moneySchema.nullable(),
  /** Tag names, alphabetical. */
  tags: z.array(z.string()),
  /** An open duplicate flag involves this contact (show the banner; review in …/duplicates). */
  hasOpenDuplicate: z.boolean(),
  createdAt: isoDate,
  updatedAt: isoDate,
};

/** A row of the contact list. */
export const contactListItemSchema = z.strictObject(contactCore);
export type ContactListItem = z.infer<typeof contactListItemSchema>;
export const contactListSchema = apiListSchema(contactListItemSchema);

/** One contact (GET, create, edit). The timeline is separate (…/timeline). */
export const contactSchema = z.strictObject({
  ...contactCore,
  customFields: customFieldValuesSchema,
  /** The latest record per channel; null = no consent recorded (messages are not sent). */
  consent: z.strictObject({
    whatsapp: consentRecordSchema.nullable(),
    email: consentRecordSchema.nullable(),
  }),
  createdBy: activityActorSchema,
  /**
   * How the person first and last reached the business (Week 5, contact-touches.ts). Always sent; optional here only
   * until every mock has them.
   */
  firstTouch: contactTouchSchema.nullable().optional(),
  lastTouch: contactTouchSchema.nullable().optional(),
});
export type Contact = z.infer<typeof contactSchema>;

const hasPhoneOrEmail = (body: {
  phone?: string | null | undefined;
  email?: string | null | undefined;
}) => (body.phone ?? null) !== null || (body.email ?? null) !== null;

export const createContactRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(CONTACT_LIMITS.nameMax).optional(),
    phone: phoneInputSchema.optional(),
    email: emailSchema.optional(),
    city: z.string().trim().min(1).max(CONTACT_LIMITS.cityMax).optional(),
    /** Created when new (case-insensitive match on existing names). */
    tags: z.array(tagName).max(CONTACT_LIMITS.tagsPerContact).optional(),
    customFields: customFieldValuesSchema.optional(),
  })
  .refine(hasPhoneOrEmail, { error: 'Add a phone number or an email', path: ['phone'] });
export type CreateContactRequest = z.infer<typeof createContactRequestSchema>;

/**
 * Only the fields that change; `null` clears one (a contact must keep a phone or an email: 400).
 * `tags` replaces the whole list. `customFields` changes only the IDs sent. Lead status has its own
 * route.
 */
export const updateContactRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(CONTACT_LIMITS.nameMax).nullable().optional(),
    phone: phoneInputSchema.nullable().optional(),
    email: emailSchema.nullable().optional(),
    city: z.string().trim().min(1).max(CONTACT_LIMITS.cityMax).nullable().optional(),
    tags: z.array(tagName).max(CONTACT_LIMITS.tagsPerContact).optional(),
    customFields: customFieldValuesSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { error: 'Send at least one field to change' })
  .refine((body) => !(body.phone === null && body.email === null), {
    error: 'A contact needs a phone number or an email',
    path: ['phone'],
  });
export type UpdateContactRequest = z.infer<typeof updateContactRequestSchema>;

export const setLeadStatusRequestSchema = z
  .strictObject({
    status: leadStatusSchema,
    /** Required for customer, in the business currency (400 otherwise); refused for other statuses. */
    customerValue: moneySchema.optional(),
  })
  .refine((body) => (body.status === 'customer') === (body.customerValue !== undefined), {
    error: 'A customer needs a value; other statuses take none',
    path: ['customerValue'],
  });
export type SetLeadStatusRequest = z.infer<typeof setLeadStatusRequestSchema>;

export const eraseContactResponseSchema = z.strictObject({ jobId: z.string() });

// ---- List and filters ------------------------------------------------------------------------------------

/** One value or several (`?tag=a&tag=b`), always read as an array. */
function oneOrMany<T extends z.ZodType>(item: T) {
  return z
    .union([item, z.array(item).max(20)])
    .transform((value) => (Array.isArray(value) ? value : [value]) as z.output<T>[]);
}

/**
 * Filters shared by the list and the export. Values of one filter combine with OR, filters with AND.
 * `createdFrom` and `createdTo` are calendar days in the business's timezone, both inclusive.
 */
const contactFilterShape = {
  /**
   * Name, phone or email; at least 2 characters. A phone typed with spaces, dashes or a +91 prefix
   * is normalised before matching.
   */
  q: z.string().trim().min(2).max(100).optional(),
  /** Tag IDs. */
  tag: uuid,
  source: contactSourceSchema,
  leadStatus: leadStatusSchema,
  city: z.string().trim().min(1).max(CONTACT_LIMITS.cityMax).optional(),
  createdFrom: calendarDateSchema.optional(),
  createdTo: calendarDateSchema.optional(),
};
const datesInOrder = (q: { createdFrom?: string | undefined; createdTo?: string | undefined }) =>
  q.createdFrom === undefined || q.createdTo === undefined || q.createdFrom <= q.createdTo;

/** GET …/contacts: newest first (createdAt, then id). */
export const listContactsQuerySchema = paginationQuerySchema
  .extend({
    cursor: z.string().min(1).optional(),
    q: contactFilterShape.q,
    tag: oneOrMany(contactFilterShape.tag).optional(),
    source: oneOrMany(contactFilterShape.source).optional(),
    leadStatus: oneOrMany(contactFilterShape.leadStatus).optional(),
    city: contactFilterShape.city,
    createdFrom: contactFilterShape.createdFrom,
    createdTo: contactFilterShape.createdTo,
  })
  .refine(datesInOrder, {
    error: '`createdFrom` must not be after `createdTo`',
    path: ['createdFrom'],
  });
export type ListContactsQuery = z.input<typeof listContactsQuerySchema>;

/** The same filters as a JSON body (export). */
export const contactFiltersSchema = z
  .strictObject({
    q: contactFilterShape.q,
    tag: z.array(contactFilterShape.tag).max(20).optional(),
    source: z.array(contactFilterShape.source).max(20).optional(),
    leadStatus: z.array(contactFilterShape.leadStatus).max(20).optional(),
    city: contactFilterShape.city,
    createdFrom: contactFilterShape.createdFrom,
    createdTo: contactFilterShape.createdTo,
  })
  .refine(datesInOrder, {
    error: '`createdFrom` must not be after `createdTo`',
    path: ['createdFrom'],
  });
export type ContactFilters = z.infer<typeof contactFiltersSchema>;

/** The "Leads" preset of the list and the export: open leads. */
export const LEADS_PRESET: Readonly<ContactFilters> = Object.freeze({
  leadStatus: ['new', 'contacted'] satisfies LeadStatus[],
});

// ---- Timeline --------------------------------------------------------------------------------------------

/**
 * Timeline event types written now (later modules add `message.sent`, …: show unknown types with a generic sentence, never hide them). `data` per type:
 */
export const CONTACT_TIMELINE_TYPES = [
  /** data { source, importId? } (importId when source is import) */
  'contact.created',
  /** data { changes: { <field>: { from, to } } } (name, phone, email, city, custom field IDs) */
  'contact.updated',
  /** data { importId, fileName, tags, filled? } (filled: fields an import filled in) */
  'contact.imported',
  /**
   * data { from, to, customerValue?, cause? }. Day 17: `cause: 're_enquired'` (Lost → New by the
   * system, with the reason "Re-enquired") when a Lost contact sends a new lead or form.
   */
  'lead_status.changed',
  /** data { channel, status, source } */
  'consent.recorded',
  /** data { tag } */
  'tag.added',
  'tag.removed',
  /** data { text } */
  'note.added',
  /** data { duplicateId, otherContactId, matchedOn } */
  'duplicate.flagged',
  'duplicate.dismissed',
  /** data {} */
  'contact.deleted',
  'contact.restored',
  /**
   * Day 16: a Meta instant-form lead created or matched the contact. data { leadId, metaLeadId,
   * formId, metaFormId, formName, metaCampaignId, metaAdsetId, metaAdId, isOrganic, via, outcome
   * (created | matched), answers: [{ question, answer }], consentGiven: { whatsapp, email },
   * invalid?: ['phone' | 'email'] (received but not usable), previousLeadStatus? (day 17: an
   * existing contact enquired again; its lead status before this lead) }
   */
  'ad_lead.received',
  /**
   * Day 23: a form on the business's website created or matched the contact. data { leadId, submissionId, siteId,
   * formId, formName, pagePath, outcome (created | matched), answers: [{ question, answer }], consentGiven:
   * { whatsapp, email }, campaignId, adId (our own, or null), utm: { source?, medium?, campaign?, content?,
   * term? }, invalid?, previousLeadStatus? }
   */
  'form.submitted',
  /**
   * Week 5: the person reached the business on a channel, or was added by a module (contact-channels.ts). data
   * { channel, outcome (created | matched), touch, consentGiven: { whatsapp, email }, invalid?, previousLeadStatus? }.
   *
   * From Week 5 every entry that brought the person in has `data.touch` (contactTouchSchema): `ad_lead.received`,
   * `form.submitted`, `contact.imported`, `channel.received`, and `contact.created` of a contact added by hand.
   */
  'channel.received',
  /** Week 7: our instant reply to a new lead went out. data { leadId, channel (whatsapp | email) } */
  'lead.reply_sent',
] as const;

export const contactTimelineEventSchema = z.strictObject({
  id: uuid,
  type: activityActionSchema,
  actor: activityActorSchema,
  /** Why: always present for AI events. */
  reason: z.string().nullable(),
  data: z.record(z.string(), z.json()),
  occurredAt: isoDate,
});
export type ContactTimelineEvent = z.infer<typeof contactTimelineEventSchema>;
/** Newest first. */
export const contactTimelineSchema = apiListSchema(contactTimelineEventSchema);
export const listTimelineQuerySchema = paginationQuerySchema.extend({ cursor: uuid.optional() });

export const addContactNoteRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(CONTACT_LIMITS.noteMax),
});

// ---- Duplicates ------------------------------------------------------------------------------------------

export const DUPLICATE_MATCHES = ['phone', 'email'] as const;
export const DUPLICATE_STATUSES = ['open', 'dismissed'] as const;

/**
 * A possible duplicate pair. A dismissed pair stays dismissed for the values that matched; if one of
 * them is edited to match on another value, a new flag is created.
 */
export const duplicateSchema = z.strictObject({
  id: uuid,
  contacts: z.tuple([contactListItemSchema, contactListItemSchema]),
  matchedOn: z.array(z.enum(DUPLICATE_MATCHES)).min(1),
  status: z.enum(DUPLICATE_STATUSES),
  createdAt: isoDate,
  dismissedAt: isoDate.nullable(),
  dismissedBy: activityActorSchema.nullable(),
});
export type Duplicate = z.infer<typeof duplicateSchema>;
/** Newest first. */
export const duplicateListSchema = apiListSchema(duplicateSchema);
export const listDuplicatesQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
  status: z.enum(DUPLICATE_STATUSES).default('open'),
});
export const duplicateCountSchema = z.strictObject({ open: z.int().nonnegative() });
