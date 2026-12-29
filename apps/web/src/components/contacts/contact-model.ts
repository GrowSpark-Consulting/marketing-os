/**
 * The contacts screens' view model. This is a UI shape, NOT the API contract
 * (packages/contracts/src/shared/contacts.ts, D19): `contacts-adapter.ts` maps the contract's
 * responses to these types, so the components do not change with the wire format.
 *
 * Rules the model encodes (V1 plan 9.1 and 9.2, Week 2 Backend Plan day 11, decision D13):
 * - lead status is New → Contacted → Customer (with a value in minor units + currency) → Lost;
 * - consent is recorded per channel (WhatsApp and email) as granted or withdrawn, with its source,
 *   the exact wording shown, the time and, where available, the IP address;
 * - custom fields are text, number, date or single choice, up to 50 per business;
 * - duplicates are flagged for review, never merged automatically.
 */
import { currencyDigits, parseMoneyInput, type Money } from '@/lib/format';

export const LEAD_STATUSES = ['new', 'contacted', 'customer', 'lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  customer: 'Customer',
  lost: 'Lost',
};

/** The contract's sources (CONTACT_SOURCES): WhatsApp and email inbound come with later modules. */
export type ContactSource = 'manual' | 'import' | 'form' | 'ad_lead' | 'whatsapp' | 'email';

export const CONTACT_SOURCE_LABELS: Record<ContactSource, string> = {
  manual: 'Added by hand',
  import: 'Import',
  form: 'Website form',
  ad_lead: 'Meta lead ad',
  whatsapp: 'WhatsApp',
  email: 'Email',
};

export const CONSENT_CHANNELS = ['whatsapp', 'email'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export const CONSENT_CHANNEL_LABELS: Record<ConsentChannel, string> = {
  whatsapp: 'WhatsApp',
  email: 'Email',
};

export type ConsentSource = 'form' | 'import' | 'manual' | 'ad_lead';

export const CONSENT_SOURCE_LABELS: Record<ConsentSource, string> = {
  form: 'Website form',
  import: 'Import',
  manual: 'Recorded by a team member',
  ad_lead: 'Meta lead ad',
};

/** The latest consent record for one channel. No record: we may not message on that channel. */
export type ConsentRecord = {
  channel: ConsentChannel;
  status: 'granted' | 'withdrawn';
  source: ConsentSource;
  /** The exact wording the person saw, when there was any. */
  wording: string | null;
  /** ISO 8601 timestamp from the server. */
  recordedAt: string;
  ipAddress: string | null;
};

/** One row of the contact list. */
export type ContactSummary = {
  id: string;
  name: string | null;
  /** E.164, normalised by the server. */
  phone: string | null;
  /** Lower-cased by the server. */
  email: string | null;
  city: string | null;
  source: ContactSource;
  leadStatus: LeadStatus;
  /** Set when leadStatus is customer. */
  customerValue: Money | null;
  tags: readonly string[];
  /** ISO 8601 timestamp from the server. */
  createdAt: string;
  /** True while the contact has an open duplicate flag. */
  possibleDuplicate: boolean;
};

export type CustomFieldType = 'text' | 'number' | 'date' | 'single_choice';

export const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  single_choice: 'Single choice',
};

/** Decision D13: up to 50 custom fields per business. */
export const MAX_CUSTOM_FIELDS = 50;

export type CustomFieldDefinition = {
  id: string;
  label: string;
  type: CustomFieldType;
  /** Single choice only. */
  choices?: readonly string[] | undefined;
};

/**
 * A custom field value as the screens hold it: text for text and single choice, a number for
 * number, a calendar day ("YYYY-MM-DD") for date. Null: not filled in.
 */
export type CustomFieldValue = string | number | null;

export type TimelineEventKind =
  | 'created'
  | 'updated'
  | 'lead_status'
  | 'consent'
  | 'tag'
  | 'form'
  | 'ad_lead'
  | 'message'
  | 'duplicate'
  | 'note';

export type TimelineEvent = {
  id: string;
  kind: TimelineEventKind;
  /** One sentence the server or adapter writes, e.g. "Lead status changed to Customer". */
  summary: string;
  detail?: string | undefined;
  /** What the person answered in a form, in the form's order. */
  answers?: readonly { question: string; answer: string }[] | undefined;
  /** "Priya", "AI" or "System". */
  actorLabel?: string | undefined;
  /** ISO 8601 timestamp from the server. */
  occurredAt: string;
};

export type ContactDetail = ContactSummary & {
  consent: readonly ConsentRecord[];
  customFields: Readonly<Record<string, CustomFieldValue>>;
  timeline: readonly TimelineEvent[];
};

export type DuplicateMatch = 'phone' | 'email';

/** One open duplicate flag: two contacts in the same business with the same phone or email. */
export type DuplicateFlag = {
  id: string;
  matchedOn: readonly DuplicateMatch[];
  contacts: readonly [ContactSummary, ContactSummary];
  /** ISO 8601 timestamp from the server. */
  flaggedAt: string;
};

/** The list's filters (Week 2 Backend Plan day 11): tag, source, lead status, city, created date. */
export type ContactFilters = {
  search: string;
  tag: string;
  source: ContactSource | '';
  /** 'open': the "Leads" preset (LEADS_PRESET: New or Contacted). */
  leadStatus: LeadStatus | 'open' | '';
  city: string;
  /** Calendar days "YYYY-MM-DD" in the business timezone; "" for no limit. */
  createdFrom: string;
  createdTo: string;
};

export const EMPTY_FILTERS: ContactFilters = {
  search: '',
  tag: '',
  source: '',
  leadStatus: '',
  city: '',
  createdFrom: '',
  createdTo: '',
};

/** Filters other than the search box that are set. */
export function activeFilterCount(filters: ContactFilters): number {
  const keys: (keyof ContactFilters)[] = [
    'tag',
    'source',
    'leadStatus',
    'city',
    'createdFrom',
    'createdTo',
  ];
  return keys.filter((key) => filters[key].trim() !== '').length;
}

export function hasAnyFilter(filters: ContactFilters): boolean {
  return filters.search.trim() !== '' || activeFilterCount(filters) > 0;
}

/** The created-date range is valid when either end is open or the end is not before the start. */
export function createdRangeError(filters: ContactFilters): string | null {
  if (filters.createdFrom === '' || filters.createdTo === '') return null;
  // ISO calendar days compare correctly as strings.
  return filters.createdTo < filters.createdFrom
    ? 'The end date must be on or after the start date.'
    : null;
}

/** What to call a contact: the name, else the phone, else the email. */
export function contactDisplayName(contact: Pick<ContactSummary, 'name' | 'phone' | 'email'>) {
  const name = contact.name?.trim();
  if (name) return name;
  return contact.phone ?? contact.email ?? 'Unnamed contact';
}

export type LeadStatusInput = { status: LeadStatus; valueText: string; currency: string };

export type LeadStatusChange = { status: LeadStatus; customerValue: Money | null };

export type LeadStatusValidation =
  { ok: true; value: LeadStatusChange } | { ok: false; error: string };

/**
 * Client-side check for a lead status change (the API checks again, CLAUDE.md rule 10). Customer
 * needs a value in the business currency as integer minor units (rule 16); the other statuses
 * carry no value.
 */
export function validateLeadStatus(input: LeadStatusInput): LeadStatusValidation {
  if (input.status !== 'customer') {
    return { ok: true, value: { status: input.status, customerValue: null } };
  }
  const parsed = parseMoneyInput(input.valueText, input.currency);
  if (parsed.ok) {
    return {
      ok: true,
      value: {
        status: 'customer',
        customerValue: { amountMinor: parsed.amountMinor, currency: input.currency },
      },
    };
  }
  if (parsed.reason === 'empty') return { ok: false, error: 'Enter the customer value.' };
  if (parsed.reason === 'too_many_decimals') {
    return {
      ok: false,
      error: `Use at most ${String(currencyDigits(input.currency) ?? 0)} decimal places.`,
    };
  }
  return { ok: false, error: 'Enter a value such as 25000 or 25000.50.' };
}

/** The current consent for a channel, or null when nothing was ever recorded. */
export function consentFor(
  records: readonly ConsentRecord[],
  channel: ConsentChannel,
): ConsentRecord | null {
  let latest: ConsentRecord | null = null;
  for (const record of records) {
    if (record.channel !== channel) continue;
    if (latest === null || record.recordedAt > latest.recordedAt) latest = record;
  }
  return latest;
}

const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDay(text: string): boolean {
  if (!CALENDAR_DAY.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

export type CustomFieldValidation =
  { ok: true; value: CustomFieldValue } | { ok: false; error: string };

/** A typed custom field value to the model's value. Blank always clears the field. */
export function parseCustomFieldInput(
  definition: CustomFieldDefinition,
  text: string,
): CustomFieldValidation {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, value: null };
  switch (definition.type) {
    case 'text':
      return { ok: true, value: trimmed };
    case 'number': {
      if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return { ok: false, error: 'Enter a number.' };
      return { ok: true, value: Number(trimmed) };
    }
    case 'date':
      return isCalendarDay(trimmed)
        ? { ok: true, value: trimmed }
        : { ok: false, error: 'Enter a date.' };
    case 'single_choice':
      return definition.choices?.includes(trimmed)
        ? { ok: true, value: trimmed }
        : { ok: false, error: 'Pick one of the choices.' };
  }
}

export type CustomFieldDefinitionInput = {
  label: string;
  type: CustomFieldType;
  choicesText: string;
};

export type CustomFieldDefinitionErrors = Partial<Record<'label' | 'choices', string>>;

export type CustomFieldDefinitionValidation =
  | { ok: true; value: Omit<CustomFieldDefinition, 'id'> }
  | { ok: false; errors: CustomFieldDefinitionErrors };

/** Choices are typed one per line; blanks and repeats are dropped. */
export function parseChoices(text: string): string[] {
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    const choice = line.trim();
    if (choice !== '') seen.add(choice);
  }
  return [...seen];
}

/** Client-side checks for a new custom field (the API checks again, including the limit of 50). */
export function validateCustomFieldDefinition(
  input: CustomFieldDefinitionInput,
  existing: readonly CustomFieldDefinition[],
): CustomFieldDefinitionValidation {
  const errors: CustomFieldDefinitionErrors = {};
  const label = input.label.trim();
  if (label === '') {
    errors.label = 'Enter a name.';
  } else if (existing.some((field) => field.label.toLowerCase() === label.toLowerCase())) {
    errors.label = 'A field with this name already exists.';
  }

  const value: Omit<CustomFieldDefinition, 'id'> = { label, type: input.type };
  if (input.type === 'single_choice') {
    const choices = parseChoices(input.choicesText);
    if (choices.length < 2) errors.choices = 'Enter at least two choices, one per line.';
    value.choices = choices;
  }

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

/**
 * An edit of an existing custom field. The type never changes (D19). For single choice, `choices`
 * is the full new list: `originalIndex` points at the choice it renames (so contacts keep it),
 * null for a new choice; a choice left out is removed (the server refuses with `choice_in_use`
 * while contacts still have it).
 */
export type CustomFieldEdit = {
  label: string;
  choices?: { originalIndex: number | null; label: string }[] | undefined;
};

export type CustomFieldEditInput = {
  label: string;
  type: CustomFieldType;
  choices: { originalIndex: number | null; label: string }[];
};

export type CustomFieldEditErrors = Partial<Record<'label' | 'choices', string>>;

export type CustomFieldEditValidation =
  { ok: true; value: CustomFieldEdit } | { ok: false; errors: CustomFieldEditErrors };

const FIELD_LABEL_MAX = 50;
const CHOICE_LABEL_MAX = 50;

/** Client-side checks for an edit (the API checks again). Blank new choices are dropped. */
export function validateCustomFieldEdit(
  input: CustomFieldEditInput,
  id: string,
  existing: readonly CustomFieldDefinition[],
): CustomFieldEditValidation {
  const errors: CustomFieldEditErrors = {};
  const label = input.label.trim();
  if (label === '') {
    errors.label = 'Enter a name.';
  } else if (label.length > FIELD_LABEL_MAX) {
    errors.label = `Use at most ${FIELD_LABEL_MAX} characters.`;
  } else if (
    existing.some((field) => field.id !== id && field.label.toLowerCase() === label.toLowerCase())
  ) {
    errors.label = 'A field with this name already exists.';
  }

  const value: CustomFieldEdit = { label };
  if (input.type === 'single_choice') {
    const choices = input.choices
      .map((choice) => ({ originalIndex: choice.originalIndex, label: choice.label.trim() }))
      .filter((choice) => !(choice.originalIndex === null && choice.label === ''));
    const lower = choices.map((choice) => choice.label.toLowerCase());
    if (choices.length === 0) {
      errors.choices = 'Keep at least one choice.';
    } else if (choices.some((choice) => choice.label === '')) {
      errors.choices = 'A choice cannot be empty. Remove it instead.';
    } else if (choices.some((choice) => choice.label.length > CHOICE_LABEL_MAX)) {
      errors.choices = `Each choice can have at most ${CHOICE_LABEL_MAX} characters.`;
    } else if (new Set(lower).size !== lower.length) {
      errors.choices = 'Each choice can appear only once.';
    }
    value.choices = choices;
  }

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

export type ContactInput = { name: string; phone: string; email: string; city: string };

export type ContactInputErrors = Partial<Record<'phone' | 'email', string>>;

export type ContactInputValue = {
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
};

export type ContactInputValidation =
  { ok: true; value: ContactInputValue } | { ok: false; errors: ContactInputErrors };

// Quick feedback only. The server normalises phones to E.164 and lower-cases emails, and its
// answer (VALIDATION_ERROR details) is what counts.
const PHONE_CHARS = /^\+?[\d\s\-().]{6,20}$/;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function blankToNull(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === '' ? null : trimmed;
}

/** A contact needs a phone or an email so every module can reach and de-duplicate it. */
export function validateContactInput(input: ContactInput): ContactInputValidation {
  const errors: ContactInputErrors = {};
  const value: ContactInputValue = {
    name: blankToNull(input.name),
    phone: blankToNull(input.phone),
    email: blankToNull(input.email),
    city: blankToNull(input.city),
  };
  if (value.phone === null && value.email === null) {
    errors.phone = 'Enter a phone number or an email.';
  }
  if (value.phone !== null && !PHONE_CHARS.test(value.phone)) {
    errors.phone = 'Enter a phone number such as +91 98765 43210.';
  }
  if (value.email !== null && !EMAIL_SHAPE.test(value.email)) {
    errors.email = 'Enter an email such as name@example.com.';
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}
