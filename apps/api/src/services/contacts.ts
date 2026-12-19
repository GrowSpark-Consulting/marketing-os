/**
 * Contacts helpers for the routes (Week 2 plan day 11; contracts shared/contacts.ts; D19).
 *
 * - Clean data on the way in: phones to E.164 in the business's country (`invalid_phone` on
 *   `phone`), emails trimmed and lower-cased (the contract's emailSchema).
 * - Tags by name, case-insensitive, created when new.
 * - Custom field values checked against the business's active fields.
 * - Duplicate flags: same normalised phone or email as another active contact → an open flag for
 *   review; never merged. A dismissed pair stays dismissed for the values that matched.
 * - The timeline (contact_events) holds the values; the activity log holds IDs and field names only
 *   (approved 19 Dec 2026), so an erase leaves no personal data behind.
 *
 * Everything runs on the tenant client of the current context, or a transaction of it.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  calendarDateSchema,
  CONTACT_LIMITS,
  type Contact as ContactResponse,
  type ContactListItem,
  type ContactTimelineEvent,
  type ConsentRecord,
  type CustomField as CustomFieldResponse,
} from '@marketing-os/contracts';
import { getContext, normalizePhone, ValidationError } from '@marketing-os/core';
import type {
  Contact,
  ContactConsent,
  ContactCustomField,
  ContactEvent,
  TenantClient,
  TenantTransaction,
} from '@marketing-os/db';
import { memberNames } from '../routes/activity.js';

export type ContactsDb = TenantClient | TenantTransaction;
type ActivityActor = ContactResponse['createdBy'];

/** Restore is possible this long after a soft delete (rule 19). */
export const CONTACT_RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string): boolean => UUID.test(value);

/** A contact that is visible: not soft-deleted, no erase requested. */
export const ACTIVE = { deletedAt: null, eraseRequestedAt: null } as const;

export interface BusinessFacts {
  country: string;
  currency: string;
  timezone: string;
}

export async function businessFacts(db: ContactsDb): Promise<BusinessFacts> {
  const row = await db.business.findFirst({
    select: { country: true, currency: true, timezone: true },
  });
  return {
    country: row?.country ?? 'IN',
    currency: row?.currency ?? 'INR',
    timezone: row?.timezone ?? 'Asia/Kolkata',
  };
}

export function invalid(path: string, code: string, message: string): ValidationError {
  return new ValidationError('The request is invalid.', {
    details: { issues: [{ path, code, message }] },
  });
}

/** E.164, or 400 `invalid_phone` on `phone`. */
export function contactPhone(raw: string, country: string): string {
  const phone = normalizePhone(raw, country);
  if (phone === null) throw invalid('phone', 'invalid_phone', 'Enter a valid phone number');
  return phone;
}

/** The actor of the current request, as stored on rows. */
export function actorNow(): { type: 'user' | 'ai' | 'system'; userId: string | null } {
  const ctx = getContext();
  return { type: ctx.actorType, userId: ctx.userId ?? null };
}

export function actorView(
  type: 'user' | 'ai' | 'system',
  userId: string | null,
  names: Map<string, string>,
): ActivityActor {
  return { type, userId, name: userId === null ? null : (names.get(userId) ?? null) };
}

// ---- Timeline ------------------------------------------------------------------------------------------

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type EventData = Record<string, JsonValue>;

/** Adds one timeline event (contracts CONTACT_TIMELINE_TYPES) for the current actor. */
export async function addEvent(
  tx: ContactsDb,
  contactId: string,
  type: string,
  data: EventData = {},
  reason: string | null = null,
): Promise<ContactEvent> {
  const actor = actorNow();
  return tx.contactEvent.create({
    data: {
      businessId: getContext().requireBusinessId(),
      contactId,
      type,
      actorType: actor.type,
      actorUserId: actor.userId,
      reason,
      data,
    },
  });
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

// ---- Tags ----------------------------------------------------------------------------------------------

export const tagKey = (name: string): string => name.trim().toLowerCase();

/** Tag IDs for these names (case-insensitive), creating the missing ones. One per name key. */
export async function resolveTags(
  tx: TenantTransaction,
  names: readonly string[],
): Promise<Map<string, { id: string; name: string }>> {
  const wanted = new Map<string, string>();
  for (const name of names) {
    const key = tagKey(name);
    if (!wanted.has(key)) wanted.set(key, name.trim());
  }
  const found = await tx.contactTag.findMany({
    where: { nameKey: { in: [...wanted.keys()] } },
    select: { id: true, name: true, nameKey: true },
  });
  const byKey = new Map(found.map((tag) => [tag.nameKey, { id: tag.id, name: tag.name }]));
  for (const [key, name] of wanted) {
    if (byKey.has(key)) continue;
    const created = await tx.contactTag.create({
      data: { businessId: getContext().requireBusinessId(), name, nameKey: key },
      select: { id: true, name: true },
    });
    byKey.set(key, created);
  }
  return byKey;
}

/** Tag names per contact, alphabetical. */
export async function tagsOf(
  db: ContactsDb,
  contactIds: readonly string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>(contactIds.map((id) => [id, []]));
  if (contactIds.length === 0) return result;
  const links = await db.contactTagLink.findMany({
    where: { contactId: { in: [...contactIds] } },
    select: { contactId: true, tag: { select: { name: true, nameKey: true } } },
    orderBy: { tag: { nameKey: 'asc' } },
  });
  for (const link of links) result.get(link.contactId)?.push(link.tag.name);
  return result;
}

// ---- Custom fields -------------------------------------------------------------------------------------

/** A type alias, not an interface: Prisma's JSON input needs an index-signature-compatible shape. */
export type Choice = { id: string; label: string };

export function choicesOf(field: Pick<ContactCustomField, 'choices'>): Choice[] {
  const raw = field.choices;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return [];
    const { id, label } = item as Record<string, unknown>;
    return typeof id === 'string' && typeof label === 'string' ? [{ id, label }] : [];
  });
}

export function newChoices(labels: readonly string[]): Choice[] {
  return labels.map((label) => ({ id: randomUUIDv7(), label }));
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

export type CustomValues = Record<string, string | number>;

export function storedValues(row: Pick<Contact, 'customFields'>): CustomValues {
  const raw = row.customFields;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: CustomValues = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' || typeof value === 'number') out[key] = value;
  }
  return out;
}

/**
 * Applies `changes` (field ID → value or null) to `current`, checking each value against its active
 * field (400 on `customFields.<id>`). Returns the new values and the changed field IDs.
 */
export async function applyCustomValues(
  tx: ContactsDb,
  current: CustomValues,
  changes: Record<string, string | number | null>,
): Promise<{ values: CustomValues; changed: Record<string, { from: JsonValue; to: JsonValue }> }> {
  const ids = Object.keys(changes);
  const values = new Map(Object.entries(current));
  const changed: Record<string, { from: JsonValue; to: JsonValue }> = {};
  if (ids.length === 0) return { values: { ...current }, changed };
  const fields = await tx.contactCustomField.findMany({
    where: { id: { in: ids }, archivedAt: null },
  });
  const byId = new Map(fields.map((field) => [field.id, field]));
  for (const [id, raw] of Object.entries(changes)) {
    const path = `customFields.${id}`;
    const field = byId.get(id);
    if (field === undefined) throw invalid(path, 'unknown_field', 'There is no such field');
    let value: string | number | null = raw;
    if (raw !== null) {
      switch (field.type) {
        case 'text': {
          const text = typeof raw === 'string' ? raw.trim() : '';
          if (typeof raw !== 'string' || text.length > CONTACT_LIMITS.customTextMax) {
            throw invalid(path, 'invalid_value', 'Enter text (500 characters at most)');
          }
          value = text === '' ? null : text;
          break;
        }
        case 'number':
          if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            throw invalid(path, 'invalid_value', 'Enter a number');
          }
          break;
        case 'date':
          if (typeof raw !== 'string' || !calendarDateSchema.safeParse(raw).success) {
            throw invalid(path, 'invalid_value', 'Enter a date as YYYY-MM-DD');
          }
          break;
        case 'single_choice':
          if (typeof raw !== 'string' || !choicesOf(field).some((choice) => choice.id === raw)) {
            throw invalid(path, 'invalid_value', 'Pick one of the field’s choices');
          }
          break;
      }
    }
    const before = values.get(id) ?? null;
    if (value === null) values.delete(id);
    else values.set(id, value);
    if (before !== value) changed[id] = { from: before, to: value };
  }
  return { values: Object.fromEntries(values), changed };
}

// ---- Consent -------------------------------------------------------------------------------------------

export function toConsentRecord(row: ContactConsent, names: Map<string, string>): ConsentRecord {
  return {
    id: row.id,
    // `sms` is stored only from V2, when the contract accepts it.
    channel: row.channel === 'email' ? 'email' : 'whatsapp',
    status: row.status,
    source: row.source,
    wording: row.wording,
    ipAddress: row.ipAddress,
    recordedAt: row.recordedAt.toISOString(),
    recordedBy: actorView(row.recordedByType, row.recordedByUserId, names),
  };
}

/** The latest consent record per channel of one contact. */
export async function latestConsents(
  db: ContactsDb,
  contactId: string,
): Promise<{ whatsapp: ContactConsent | null; email: ContactConsent | null }> {
  const [whatsapp, email] = await Promise.all(
    (['whatsapp', 'email'] as const).map((channel) =>
      db.contactConsent.findFirst({
        where: { contactId, channel },
        // The latest proof is the one recorded last (same rule as gateway consent.filterEligible).
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      }),
    ),
  );
  return { whatsapp: whatsapp ?? null, email: email ?? null };
}

// ---- Duplicates ----------------------------------------------------------------------------------------

/** Contacts (of these) that are part of an open flag whose other contact is active too. */
export async function withOpenDuplicate(
  db: ContactsDb,
  contactIds: readonly string[],
): Promise<Set<string>> {
  if (contactIds.length === 0) return new Set();
  const ids = [...contactIds];
  const flags = await db.contactDuplicate.findMany({
    where: {
      status: 'open',
      OR: [{ contactAId: { in: ids } }, { contactBId: { in: ids } }],
      contactA: ACTIVE,
      contactB: ACTIVE,
    },
    select: { contactAId: true, contactBId: true },
  });
  return new Set(flags.flatMap((flag) => [flag.contactAId, flag.contactBId]));
}

export function matchedOn(flag: {
  matchedPhone: string | null;
  matchedEmail: string | null;
}): ('phone' | 'email')[] {
  return [
    ...(flag.matchedPhone === null ? [] : (['phone'] as const)),
    ...(flag.matchedEmail === null ? [] : (['email'] as const)),
  ];
}

/**
 * Flags this contact against every other active contact with the same phone or email. Run after a
 * create, an edit of the phone or email, or a restore, inside the same serializable transaction.
 * - An open flag of the pair is updated to what matches now (and removed if nothing matches).
 * - A dismissed flag of the pair covers the values it matched; a match on another value opens a new
 *   flag.
 * Each new flag adds `duplicate.flagged` to both contacts' timelines.
 */
export async function flagDuplicates(
  tx: TenantTransaction,
  contact: Pick<Contact, 'id' | 'phone' | 'email'>,
): Promise<void> {
  const businessId = getContext().requireBusinessId();
  const pairs = await tx.contactDuplicate.findMany({
    where: {
      status: 'open',
      OR: [{ contactAId: contact.id }, { contactBId: contact.id }],
    },
  });
  // Open flags that no longer match anything have nothing left to review.
  for (const flag of pairs) {
    const otherId = flag.contactAId === contact.id ? flag.contactBId : flag.contactAId;
    const otherContact = await tx.contact.findFirst({
      where: { id: otherId },
      select: { phone: true, email: true },
    });
    const phone =
      contact.phone !== null && otherContact?.phone === contact.phone ? contact.phone : null;
    const email =
      contact.email !== null && otherContact?.email === contact.email ? contact.email : null;
    if (phone === null && email === null) {
      await tx.contactDuplicate.delete({ where: { id: flag.id } });
    }
  }

  const or = [
    ...(contact.phone === null ? [] : [{ phone: contact.phone }]),
    ...(contact.email === null ? [] : [{ email: contact.email }]),
  ];
  if (or.length === 0) return;
  const others = await tx.contact.findMany({
    where: { ...ACTIVE, id: { not: contact.id }, OR: or },
    select: { id: true, phone: true, email: true },
    orderBy: { id: 'asc' },
    take: 50,
  });
  for (const other of others) {
    const matchedPhone =
      contact.phone !== null && other.phone === contact.phone ? contact.phone : null;
    const matchedEmail =
      contact.email !== null && other.email === contact.email ? contact.email : null;
    const [a, b] = contact.id < other.id ? [contact.id, other.id] : [other.id, contact.id];
    const existing = await tx.contactDuplicate.findMany({
      where: { contactAId: a, contactBId: b },
    });
    const open = existing.find((flag) => flag.status === 'open');
    if (open !== undefined) {
      if (open.matchedPhone !== matchedPhone || open.matchedEmail !== matchedEmail) {
        await tx.contactDuplicate.update({
          where: { id: open.id },
          data: { matchedPhone, matchedEmail },
        });
      }
      continue;
    }
    const dismissed = existing.filter((flag) => flag.status === 'dismissed');
    const phoneCovered =
      matchedPhone === null || dismissed.some((flag) => flag.matchedPhone === matchedPhone);
    const emailCovered =
      matchedEmail === null || dismissed.some((flag) => flag.matchedEmail === matchedEmail);
    if (phoneCovered && emailCovered) continue;
    const flag = await tx.contactDuplicate.create({
      data: { businessId, contactAId: a, contactBId: b, matchedPhone, matchedEmail },
    });
    const on = matchedOn(flag);
    await addEvent(tx, contact.id, 'duplicate.flagged', {
      duplicateId: flag.id,
      otherContactId: other.id,
      matchedOn: on,
    });
    await addEvent(tx, other.id, 'duplicate.flagged', {
      duplicateId: flag.id,
      otherContactId: contact.id,
      matchedOn: on,
    });
  }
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
  const [[item], fields, consent] = await Promise.all([
    toListItems(db, [row]),
    db.contactCustomField.findMany({ where: { archivedAt: null }, select: { id: true } }),
    latestConsents(db, row.id),
  ]);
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
  };
}
