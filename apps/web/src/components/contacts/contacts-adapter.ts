/**
 * Contract → contacts view model, and view-model edits → contract bodies (contracts
 * shared/contacts.ts; D19). The components keep their own shapes (contact-model.ts); only this
 * file knows the wire format.
 *
 * Two differences it bridges:
 * - single-choice custom fields: the contract stores the choice ID, the screens show the label
 *   (labels are unique per field, case-insensitive, so the mapping is exact);
 * - the tag filter: the screens pick a tag by name, the API filters by tag ID.
 */
import {
  CONTACT_LIMITS,
  LEADS_PRESET,
  type ConsentRecord as ContractConsentRecord,
  type Contact,
  type ContactListItem,
  type ContactTimelineEvent,
  type CreateContactRequest,
  type CreateCustomFieldRequest,
  type CustomField,
  type Duplicate,
  type UpdateContactRequest,
} from '@marketing-os/contracts';
import { describeIssueCode, validationIssues } from '@/lib/api/errors';
import type { ContactListQuery, UpdateCustomFieldRequest } from '@/lib/api/endpoints-contacts';
import { formatMoney } from '@/lib/format';
import {
  CONSENT_CHANNEL_LABELS,
  CONSENT_SOURCE_LABELS,
  CONTACT_SOURCE_LABELS,
  LEAD_STATUS_LABELS,
  type ConsentRecord,
  type ContactDetail,
  type ContactFilters,
  type ContactInputErrors,
  type ContactInputValue,
  type ContactSummary,
  type CustomFieldDefinition,
  type CustomFieldEdit,
  type CustomFieldValue,
  type DuplicateFlag,
  type TimelineEvent,
} from './contact-model';
import type { ConsentHistoryEntry } from './consent-history';

// ---- Contacts -----------------------------------------------------------------------------------

export function toContactSummary(item: ContactListItem): ContactSummary {
  return {
    id: item.id,
    name: item.name,
    phone: item.phone,
    email: item.email,
    city: item.city,
    source: item.source,
    leadStatus: item.leadStatus,
    customerValue: item.customerValue,
    tags: item.tags,
    createdAt: item.createdAt,
    possibleDuplicate: item.hasOpenDuplicate,
  };
}

/** The latest record per channel, as a list (no record: no consent). */
export function toConsentRecords(consent: Contact['consent']): ConsentRecord[] {
  return [consent.whatsapp, consent.email].flatMap((record) =>
    record === null
      ? []
      : [
          {
            channel: record.channel,
            status: record.status,
            source: record.source,
            wording: record.wording,
            recordedAt: record.recordedAt,
            ipAddress: record.ipAddress,
          },
        ],
  );
}

export function toContactDetail(
  contact: Contact,
  fields: readonly CustomField[],
  timeline: readonly ContactTimelineEvent[],
  locale: string,
): ContactDetail {
  const { customFields: _values, consent, createdBy: _by, ...summary } = contact;
  return {
    ...toContactSummary({ ...summary }),
    consent: toConsentRecords(consent),
    customFields: toViewCustomFieldValues(contact.customFields, fields),
    timeline: timeline.map((event) => toTimelineEvent(event, fields, locale)),
  };
}

export function toDuplicateFlag(duplicate: Duplicate): DuplicateFlag {
  return {
    id: duplicate.id,
    matchedOn: duplicate.matchedOn,
    contacts: [toContactSummary(duplicate.contacts[0]), toContactSummary(duplicate.contacts[1])],
    flaggedAt: duplicate.createdAt,
  };
}

// ---- Custom fields ------------------------------------------------------------------------------

export function toCustomFieldDefinition(field: CustomField): CustomFieldDefinition {
  return {
    id: field.id,
    label: field.label,
    type: field.type,
    ...(field.type === 'single_choice'
      ? { choices: field.choices.map((choice) => choice.label) }
      : {}),
  };
}

/** Values of the active fields only (an archived field's values are kept but hidden, D19). */
export function toViewCustomFieldValues(
  values: Contact['customFields'],
  fields: readonly CustomField[],
): Record<string, CustomFieldValue> {
  const view: Record<string, CustomFieldValue> = {};
  for (const field of fields) {
    const value = values[field.id];
    if (value === undefined) continue;
    view[field.id] =
      field.type === 'single_choice' && typeof value === 'string'
        ? (field.choices.find((choice) => choice.id === value)?.label ?? null)
        : value;
  }
  return view;
}

/** Edited values to the contract: a single-choice label becomes its choice ID. */
export function toContractCustomFieldValues(
  changes: Readonly<Record<string, CustomFieldValue>>,
  fields: readonly CustomField[],
): Record<string, string | number | null> {
  const body: Record<string, string | number | null> = {};
  for (const [fieldId, value] of Object.entries(changes)) {
    const field = fields.find((entry) => entry.id === fieldId);
    if (field === undefined) continue;
    if (field.type === 'single_choice' && typeof value === 'string') {
      const choice = field.choices.find(
        (entry) => entry.label.toLowerCase() === value.toLowerCase(),
      );
      body[fieldId] = choice?.id ?? null;
    } else {
      body[fieldId] = value;
    }
  }
  return body;
}

export function toCreateCustomFieldBody(
  definition: Omit<CustomFieldDefinition, 'id'>,
): CreateCustomFieldRequest {
  return definition.type === 'single_choice'
    ? { label: definition.label, type: definition.type, choices: [...(definition.choices ?? [])] }
    : { label: definition.label, type: definition.type };
}

/**
 * An edit → the PATCH body, with only what changed; null when nothing did. A renamed choice keeps
 * its ID so the contacts that have it keep it.
 */
export function toUpdateCustomFieldBody(
  edit: CustomFieldEdit,
  field: CustomField,
): UpdateCustomFieldRequest | null {
  const body: UpdateCustomFieldRequest = {};
  if (edit.label !== field.label) body.label = edit.label;
  if (field.type === 'single_choice' && edit.choices) {
    const choices = edit.choices.map((choice) => {
      const original =
        choice.originalIndex === null ? undefined : field.choices[choice.originalIndex];
      return original ? { id: original.id, label: choice.label } : { label: choice.label };
    });
    const unchanged =
      choices.length === field.choices.length &&
      choices.every(
        (choice, index) =>
          'id' in choice &&
          choice.id === field.choices[index]?.id &&
          choice.label === field.choices[index].label,
      );
    if (!unchanged) body.choices = choices;
  }
  return Object.keys(body).length > 0 ? body : null;
}

/**
 * Moving a field up or down swaps its position with its neighbour's: two PATCHes, the moved field
 * first. Null at either end of the list.
 */
export function swapFieldPositions(
  fields: readonly CustomField[],
  id: string,
  direction: 'up' | 'down',
): [{ id: string; position: number }, { id: string; position: number }] | null {
  const index = fields.findIndex((field) => field.id === id);
  const other = direction === 'up' ? index - 1 : index + 1;
  const moved = fields[index];
  const neighbour = fields[other];
  if (index < 0 || moved === undefined || neighbour === undefined) return null;
  // Positions can tie (the server then orders by ID) or have gaps after an archive, so a tie gets
  // distinct values that keep the new order.
  if (moved.position === neighbour.position) {
    return direction === 'up'
      ? [
          { id: moved.id, position: neighbour.position },
          { id: neighbour.id, position: neighbour.position + 1 },
        ]
      : [
          { id: moved.id, position: moved.position + 1 },
          { id: neighbour.id, position: moved.position },
        ];
  }
  return [
    { id: moved.id, position: neighbour.position },
    { id: neighbour.id, position: moved.position },
  ];
}

// ---- Edits --------------------------------------------------------------------------------------

export function toCreateContactBody(value: ContactInputValue): CreateContactRequest {
  return {
    ...(value.name === null ? {} : { name: value.name }),
    ...(value.phone === null ? {} : { phone: value.phone }),
    ...(value.email === null ? {} : { email: value.email }),
    ...(value.city === null ? {} : { city: value.city }),
  };
}

/** Only the fields that changed; null clears. Null when nothing changed. */
export function toUpdateContactBody(
  value: ContactInputValue,
  current: Pick<ContactSummary, 'name' | 'phone' | 'email' | 'city'>,
): UpdateContactRequest | null {
  const body: UpdateContactRequest = {};
  if (value.name !== current.name) body.name = value.name;
  // The server stores E.164, so "+91 98765 43210" typed for "+919876543210" is no change.
  const typedPhone = value.phone?.replace(/[\s().-]/g, '') ?? null;
  if (typedPhone !== current.phone) body.phone = value.phone;
  if (value.email?.toLowerCase() !== (current.email ?? undefined)) body.email = value.email;
  if (value.city !== current.city) body.city = value.city;
  return Object.keys(body).length > 0 ? body : null;
}

/** A tag added to the list (case-insensitive: an existing name is not repeated). */
export function withTag(tags: readonly string[], tag: string): string[] {
  const name = tag.trim().slice(0, CONTACT_LIMITS.tagMax);
  if (name === '' || tags.some((entry) => entry.toLowerCase() === name.toLowerCase())) {
    return [...tags];
  }
  return [...tags, name];
}

export function withoutTag(tags: readonly string[], tag: string): string[] {
  return tags.filter((entry) => entry.toLowerCase() !== tag.toLowerCase());
}

const PHONE_MESSAGES: Readonly<Record<string, string>> = {
  invalid_phone: 'Enter a phone number such as +91 98765 43210.',
};

/** The server's field errors on phone and email, for the form; undefined when there are none. */
export function contactFieldErrors(error: unknown): ContactInputErrors | undefined {
  const errors: ContactInputErrors = {};
  for (const issue of validationIssues(error)) {
    if (issue.path === 'phone' && errors.phone === undefined) {
      errors.phone = PHONE_MESSAGES[issue.code] ?? describeIssueCode(issue);
    }
    if (issue.path === 'email' && errors.email === undefined) {
      errors.email = describeIssueCode(issue);
    }
  }
  return Object.keys(errors).length > 0 ? errors : undefined;
}

// ---- List filters -------------------------------------------------------------------------------

/**
 * The list's filters as the API's query. `tagIds` maps tag names to IDs (GET …/contacts/tags).
 * Null when the filters cannot match anything (a tag that no longer exists), so no request is sent.
 */
export function toContactListQuery(
  filters: ContactFilters,
  tagIds: ReadonlyMap<string, string>,
): ContactListQuery | null {
  const query: ContactListQuery = {};
  const search = filters.search.trim();
  // The API searches from two characters.
  if (search.length >= 2) query.q = search.slice(0, 100);
  if (filters.tag !== '') {
    const id = tagIds.get(filters.tag.toLowerCase());
    if (id === undefined) return null;
    query.tag = [id];
  }
  if (filters.source !== '') query.source = [filters.source];
  if (filters.leadStatus === 'open') query.leadStatus = [...(LEADS_PRESET.leadStatus ?? [])];
  else if (filters.leadStatus !== '') query.leadStatus = [filters.leadStatus];
  if (filters.city.trim() !== '') query.city = filters.city.trim();
  if (filters.createdFrom !== '') query.createdFrom = filters.createdFrom;
  if (filters.createdTo !== '') query.createdTo = filters.createdTo;
  return query;
}

/** One record of `GET …/consents` (D19) for the consent history. */
export function toConsentHistoryEntry(record: ContractConsentRecord): ConsentHistoryEntry {
  return {
    id: record.id,
    channel: record.channel,
    status: record.status,
    source: record.source,
    wording: record.wording,
    recordedAt: record.recordedAt,
    ipAddress: record.ipAddress,
    recordedByLabel: actorLabel(record.recordedBy),
  };
}

// ---- Timeline -----------------------------------------------------------------------------------

function actorLabel(actor: ContactTimelineEvent['actor']): string {
  if (actor.type === 'ai') return 'AI';
  if (actor.type === 'system') return 'System';
  return actor.name ?? 'A team member';
}

function text(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === 'string' ? value : null;
}

const FIELD_NAMES: Readonly<Record<string, string>> = {
  name: 'name',
  phone: 'phone',
  email: 'email',
  city: 'city',
};

function changedFields(data: Record<string, unknown>, fields: readonly CustomField[]): string[] {
  const changes = data.changes;
  if (typeof changes !== 'object' || changes === null) return [];
  return Object.keys(changes).map(
    (key) =>
      FIELD_NAMES[key] ?? fields.find((field) => field.id === key)?.label ?? 'a custom field',
  );
}

function isLeadStatus(value: string | null): value is keyof typeof LEAD_STATUS_LABELS {
  return value !== null && value in LEAD_STATUS_LABELS;
}

function moneyIn(data: Record<string, unknown>): { amountMinor: number; currency: string } | null {
  const value = data.customerValue;
  if (typeof value !== 'object' || value === null) return null;
  const { amountMinor, currency } = value as Record<string, unknown>;
  return typeof amountMinor === 'number' && typeof currency === 'string'
    ? { amountMinor, currency }
    : null;
}

/** `data.answers` of a website form: only whole pairs of text. */
function answersIn(data: Record<string, unknown>): TimelineEvent['answers'] {
  if (!Array.isArray(data.answers)) return undefined;
  const answers = data.answers.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { question, answer } = entry as Record<string, unknown>;
    return typeof question === 'string' && typeof answer === 'string' && answer !== ''
      ? [{ question, answer }]
      : [];
  });
  return answers.length > 0 ? answers : undefined;
}

/** Where the person had written, for someone a team member added by hand (`data.touch`, D34). */
function wroteWhere(data: Record<string, unknown>): string | undefined {
  const touch = data.touch;
  if (typeof touch !== 'object' || touch === null || !('source' in touch)) return undefined;
  if (touch.source === 'whatsapp') return 'They wrote on WhatsApp';
  return touch.source === 'email' ? 'They wrote by email' : undefined;
}

/** One sentence per event type; unknown types (from later modules) get a plain fallback. */
function describeEvent(
  event: ContactTimelineEvent,
  fields: readonly CustomField[],
  locale: string,
): Pick<TimelineEvent, 'kind' | 'summary' | 'detail' | 'answers'> {
  const data = event.data;
  switch (event.type) {
    case 'contact.created': {
      const source = text(data, 'source');
      const label =
        source !== null && source in CONTACT_SOURCE_LABELS
          ? CONTACT_SOURCE_LABELS[source as keyof typeof CONTACT_SOURCE_LABELS]
          : null;
      return { kind: 'created', summary: 'Contact added', detail: label ?? undefined };
    }
    case 'contact.updated': {
      const names = changedFields(data, fields);
      return {
        kind: 'updated',
        summary: names.length > 0 ? `Changed ${names.join(', ')}` : 'Details changed',
      };
    }
    case 'contact.imported':
      return {
        kind: 'created',
        summary: 'Imported',
        detail: text(data, 'fileName') ?? undefined,
      };
    case 'lead_status.changed': {
      const to = text(data, 'to');
      const value = moneyIn(data);
      return {
        kind: 'lead_status',
        summary: `Lead status changed to ${isLeadStatus(to) ? LEAD_STATUS_LABELS[to] : 'another status'}`,
        detail: value === null ? undefined : `Value ${formatMoney(value, locale)}`,
      };
    }
    case 'consent.recorded': {
      const channel = text(data, 'channel');
      const status = text(data, 'status');
      const source = text(data, 'source');
      const channelLabel =
        channel === 'whatsapp' || channel === 'email' ? CONSENT_CHANNEL_LABELS[channel] : 'Channel';
      return {
        kind: 'consent',
        summary: `${channelLabel} consent ${status === 'withdrawn' ? 'withdrawn' : 'given'}`,
        detail:
          source !== null && source in CONSENT_SOURCE_LABELS
            ? CONSENT_SOURCE_LABELS[source as keyof typeof CONSENT_SOURCE_LABELS]
            : undefined,
      };
    }
    case 'tag.added':
      return { kind: 'tag', summary: `Tag “${text(data, 'tag') ?? ''}” added` };
    case 'tag.removed':
      return { kind: 'tag', summary: `Tag “${text(data, 'tag') ?? ''}” removed` };
    case 'note.added':
      return { kind: 'note', summary: 'Note', detail: text(data, 'text') ?? undefined };
    case 'duplicate.flagged': {
      const matched = Array.isArray(data.matchedOn)
        ? data.matchedOn.filter((entry): entry is string => typeof entry === 'string')
        : [];
      return {
        kind: 'duplicate',
        summary: 'Flagged as a possible duplicate',
        detail: matched.length > 0 ? `Same ${matched.join(' and ')}` : undefined,
      };
    }
    case 'duplicate.dismissed':
      return { kind: 'duplicate', summary: 'Marked as not a duplicate' };
    case 'contact.deleted':
      return { kind: 'updated', summary: 'Contact deleted' };
    case 'contact.restored':
      return { kind: 'updated', summary: 'Contact restored' };
    case 'form.submitted': {
      const name = text(data, 'formName');
      const page = text(data, 'pagePath');
      return {
        kind: 'form',
        summary: name ? `Sent the form “${name}”` : 'Sent a form',
        detail: page ? `On the page ${page}` : undefined,
        answers: answersIn(data),
      };
    }
    case 'channel.received':
      switch (text(data, 'channel')) {
        case 'whatsapp':
          return { kind: 'message', summary: 'Came in on WhatsApp' };
        case 'email':
          return { kind: 'message', summary: 'Came in by email' };
        case 'manual':
          return { kind: 'created', summary: 'Added by hand', detail: wroteWhere(data) };
        default:
          return { kind: 'message', summary: 'Got in touch' };
      }
    default: {
      // Never hide an event: "appointment.booked" → "Appointment booked".
      const words = event.type.replace(/[._]+/g, ' ').trim();
      return { kind: 'updated', summary: words.charAt(0).toUpperCase() + words.slice(1) };
    }
  }
}

export function toTimelineEvent(
  event: ContactTimelineEvent,
  fields: readonly CustomField[],
  locale: string,
): TimelineEvent {
  const described = describeEvent(event, fields, locale);
  return {
    id: event.id,
    ...described,
    // An AI event always says why (rule 18).
    detail: described.detail ?? event.reason ?? undefined,
    actorLabel: actorLabel(event.actor),
    occurredAt: event.occurredAt,
  };
}
