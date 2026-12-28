/**
 * Contact responses for the routes (Week 2 plan day 11; contracts shared/contacts.ts; D19). The rules
 * (normalisation, tags, custom fields, consent, duplicate flags, filters) live in @marketing-os/core
 * (contacts.ts) since day 12, shared with the import job; they are re-exported here for the routes.
 */
import {
  ACTIVE,
  actorNow,
  addEvent,
  applyCustomValues,
  businessFacts,
  checkCustomValue,
  choicesOf,
  contactFilterConditions,
  contactPhone,
  CONTACT_RESTORE_WINDOW_MS,
  flagDuplicates,
  invalid,
  isUuid,
  latestConsents,
  latestConsentsOf,
  matchedOn,
  newChoices,
  resolveTags,
  storedValues,
  tagKey,
  tagsOf,
  toTouchView,
  withOpenDuplicate,
  type BusinessFacts,
  type Choice,
  type ContactsDb,
  type CustomValues,
  type EventData,
} from '@marketing-os/core';
import type {
  Contact as ContactResponse,
  ContactListItem,
  ContactTimelineEvent,
  ConsentRecord,
  CustomField as CustomFieldResponse,
} from '@marketing-os/contracts';
import type { Contact, ContactConsent, ContactCustomField, ContactEvent } from '@marketing-os/db';
import { memberNames } from '../routes/activity.js';

export {
  ACTIVE,
  actorNow,
  addEvent,
  applyCustomValues,
  businessFacts,
  checkCustomValue,
  choicesOf,
  contactFilterConditions,
  contactPhone,
  CONTACT_RESTORE_WINDOW_MS,
  flagDuplicates,
  invalid,
  isUuid,
  latestConsents,
  latestConsentsOf,
  matchedOn,
  newChoices,
  resolveTags,
  storedValues,
  tagKey,
  tagsOf,
  withOpenDuplicate,
  type BusinessFacts,
  type Choice,
  type ContactsDb,
  type CustomValues,
  type EventData,
};

type ActivityActor = ContactResponse['createdBy'];

export function actorView(
  type: 'user' | 'ai' | 'system',
  userId: string | null,
  names: Map<string, string>,
): ActivityActor {
  return { type, userId, name: userId === null ? null : (names.get(userId) ?? null) };
}

export function toTimelineEvent(
  row: ContactEvent,
  names: Map<string, string>,
): ContactTimelineEvent {
  const data = row.data;
  return {
    id: row.id,
    type: row.type,
    actor: actorView(row.actorType, row.actorUserId, names),
    reason: row.reason,
    data:
      typeof data === 'object' && data !== null && !Array.isArray(data)
        ? (data as ContactTimelineEvent['data'])
        : {},
    occurredAt: row.occurredAt.toISOString(),
  };
}

export function toCustomFieldResponse(field: ContactCustomField): CustomFieldResponse {
  return {
    id: field.id,
    label: field.label,
    type: field.type,
    choices: choicesOf(field),
    position: field.position,
    createdAt: field.createdAt.toISOString(),
    updatedAt: field.updatedAt.toISOString(),
  };
}

export function toConsentRecord(row: ContactConsent, names: Map<string, string>): ConsentRecord {
  return {
    id: row.id,
    // `sms` is stored only from V2, when the contract accepts it.
    channel: row.channel === 'email' ? 'email' : 'whatsapp',
    status: row.status,
    // A closed list for the web app: what was said in a channel is `manual`, and `via` names the channel.
    ...(row.source === 'whatsapp' || row.source === 'email'
      ? { source: 'manual' as const, via: row.source }
      : { source: row.source }),
    wording: row.wording,
    ipAddress: row.ipAddress,
    recordedAt: row.recordedAt.toISOString(),
    recordedBy: actorView(row.recordedByType, row.recordedByUserId, names),
  };
}

// ---- Responses -----------------------------------------------------------------------------------------

export function toListItem(
  row: Contact,
  tags: Map<string, string[]>,
  duplicates: Set<string>,
): ContactListItem {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    city: row.city,
    source: row.source,
    leadStatus: row.leadStatus,
    customerValue:
      row.leadStatus === 'customer' &&
      row.customerValueMinor !== null &&
      row.customerValueCurrency !== null
        ? { amountMinor: Number(row.customerValueMinor), currency: row.customerValueCurrency }
        : null,
    tags: tags.get(row.id) ?? [],
    hasOpenDuplicate: duplicates.has(row.id),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** List rows for these contacts (tags and duplicate flags read in two queries). */
export async function toListItems(db: ContactsDb, rows: readonly Contact[]) {
  const ids = rows.map((row) => row.id);
  const [tags, duplicates] = await Promise.all([tagsOf(db, ids), withOpenDuplicate(db, ids)]);
  return rows.map((row) => toListItem(row, tags, duplicates));
}

/** One contact with its custom field values (active fields only), consent and creator. */
export async function buildContact(db: ContactsDb, row: Contact): Promise<ContactResponse> {
  const touchIds = [row.firstTouchId, row.lastTouchId].filter((id) => id !== null);
  const [[item], fields, consent, touches] = await Promise.all([
    toListItems(db, [row]),
    db.contactCustomField.findMany({ where: { archivedAt: null }, select: { id: true } }),
    latestConsents(db, row.id),
    db.contactTouch.findMany({ where: { id: { in: touchIds } } }),
  ]);
  const touch = (id: string | null) => {
    const found = touches.find((t) => t.id === id);
    return found === undefined ? null : toTouchView(found);
  };
  if (item === undefined) throw new Error('list item missing');
  const active = new Set(fields.map((field) => field.id));
  const values = Object.fromEntries(
    Object.entries(storedValues(row)).filter(([id]) => active.has(id)),
  );
  const names = await memberNames(
    [
      row.createdByUserId,
      consent.whatsapp?.recordedByUserId,
      consent.email?.recordedByUserId,
    ].filter((id): id is string => typeof id === 'string'),
  );
  return {
    ...item,
    customFields: values,
    consent: {
      whatsapp: consent.whatsapp === null ? null : toConsentRecord(consent.whatsapp, names),
      email: consent.email === null ? null : toConsentRecord(consent.email, names),
    },
    createdBy: actorView(row.createdByType, row.createdByUserId, names),
    firstTouch: touch(row.firstTouchId),
    lastTouch: touch(row.lastTouchId),
  };
}
