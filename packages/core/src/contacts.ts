/**
 * The contacts service shared by the API and the worker (Week 2 plan days 11–12; contracts
 * shared/contacts.ts; D19, D24). Moved from apps/api/src/services/contacts.ts on day 12 so the import
 * job uses the same normalisation, tag, custom-field and duplicate rules as the contact routes.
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
  emailSchema,
  type ConsentChannel,
  type ContactSource,
} from '@marketing-os/contracts';
import type {
  Contact,
  ContactConsent,
  ContactCustomField,
  ContactEvent,
  TenantClient,
  TenantTransaction,
} from '@marketing-os/db';
import { recordActivity } from './activity.js';
import { getContext } from './context.js';
import { ValidationError } from './errors.js';
import { normalizePhone } from './phone.js';
import { zonedMidnight } from './time.js';

export type ContactsDb = TenantClient | TenantTransaction;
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

/** Why a custom field value was refused (the message is the API's 400 text). */
const CUSTOM_VALUE_MESSAGES = {
  text: 'Enter text (500 characters at most)',
  number: 'Enter a number',
  date: 'Enter a date as YYYY-MM-DD',
  single_choice: 'Pick one of the field’s choices',
} as const;

/**
 * Checks one value against its field: the stored value (text trimmed; empty text is null), or
 * `ok: false` when it does not fit the field's type. Shared by the API (400) and the import (a note).
 */
export function checkCustomValue(
  field: Pick<ContactCustomField, 'type' | 'choices'>,
  raw: string | number,
): { ok: true; value: string | number | null } | { ok: false; message: string } {
  const refused = { ok: false as const, message: CUSTOM_VALUE_MESSAGES[field.type] };
  switch (field.type) {
    case 'text': {
      if (typeof raw !== 'string') return refused;
      const text = raw.trim();
      if (text.length > CONTACT_LIMITS.customTextMax) return refused;
      return { ok: true, value: text === '' ? null : text };
    }
    case 'number':
      return typeof raw === 'number' && Number.isFinite(raw) ? { ok: true, value: raw } : refused;
    case 'date':
      return typeof raw === 'string' && calendarDateSchema.safeParse(raw).success
        ? { ok: true, value: raw }
        : refused;
    case 'single_choice':
      return typeof raw === 'string' && choicesOf(field).some((choice) => choice.id === raw)
        ? { ok: true, value: raw }
        : refused;
  }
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
    let value: string | number | null = null;
    if (raw !== null) {
      const checked = checkCustomValue(field, raw);
      if (!checked.ok) throw invalid(path, 'invalid_value', checked.message);
      value = checked.value;
    }
    const before = values.get(id) ?? null;
    if (value === null) values.delete(id);
    else values.set(id, value);
    if (before !== value) changed[id] = { from: before, to: value };
  }
  return { values: Object.fromEntries(values), changed };
}

// ---- Consent -------------------------------------------------------------------------------------------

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

// ---- Find or create (day 16) -----------------------------------------------------------------------------

/** One consent the person gave explicitly (a ticked box with this exact wording). */
export interface GivenConsent {
  channel: ConsentChannel;
  /** The exact wording shown next to the box. */
  wording: string;
  source: 'form' | 'ad_lead';
  ipAddress?: string | null;
}

export interface FindOrCreateContactInput {
  name?: string | null;
  /** As received (e.g. `+91 98400 12345`, `09840012345`): normalised to E.164 in the business country. */
  phone?: string | null;
  /** As received: trimmed and lower-cased; an invalid one is dropped. */
  email?: string | null;
  city?: string | null;
  /** The source of a new contact (contracts CONTACT_SOURCES), e.g. `ad_lead`. */
  source: ContactSource;
  /** Extra data for the new contact's `contact.created` timeline event (IDs only, e.g. `{ leadId }`). */
  createdData?: EventData;
  /** Text custom field values (field ID → text) to fill when empty. Unknown or non-text fields are skipped. */
  customText?: Readonly<Record<string, string>>;
  /** Consent given with this submission: recorded as `granted` with the wording. */
  consents?: readonly GivenConsent[];
}

export interface FindOrCreateContactResult {
  /** `no_contact`: neither a valid phone nor a valid email, so nothing was written. */
  outcome: 'created' | 'matched' | 'no_contact';
  contact: Contact | null;
  /** Fields filled on a matched contact (it had none): `name`, `phone`, `email`, `city`, custom field IDs. */
  filled: string[];
  /** Values received but not usable (they stay in the caller's timeline event, never on the contact). */
  invalid: ('phone' | 'email')[];
}

const clip = (value: string | null | undefined, max: number): string | null => {
  const text = value?.trim() ?? '';
  return text === '' ? null : text.slice(0, max);
};

/**
 * Finds the contact for a lead or form submission, or creates it (V1 plan 9.1: one person per
 * business; D19; Week 4 plan day 25). Run inside the caller's serializable transaction (runSerializable)
 * together with everything else the submission writes, so a retry repeats all of it.
 *
 * - Phone to E.164 in the business country, email lower-cased; an invalid value is dropped (`invalid`).
 * - Match on the normalised phone first, then the email, among active contacts. A match is only
 *   filled in where it is empty, never overwritten (D24 `fill_empty`), with a `contact.updated` event;
 *   its lead status is kept. A new contact gets lead status New and `contact.created` with the source.
 * - Duplicate flags as for every create or edit (flagDuplicates): never merged.
 * - Consent: only what `consents` lists, as `granted`, with the exact wording. Nothing is inferred:
 *   a phone number is not WhatsApp consent and an email is not email consent.
 * - The activity log gets IDs and field names only (`contact.created` / `contact.updated`).
 */
export async function findOrCreateContact(
  tx: TenantTransaction,
  input: FindOrCreateContactInput,
): Promise<FindOrCreateContactResult> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  const facts = await businessFacts(tx);
  const invalidValues: ('phone' | 'email')[] = [];
  const rawPhone = clip(input.phone, 40);
  const phone = rawPhone === null ? null : normalizePhone(rawPhone, facts.country);
  if (rawPhone !== null && phone === null) invalidValues.push('phone');
  const rawEmail = clip(input.email, 254);
  const parsedEmail = rawEmail === null ? null : emailSchema.safeParse(rawEmail);
  const email = parsedEmail?.success === true ? parsedEmail.data : null;
  if (rawEmail !== null && email === null) invalidValues.push('email');
  if (phone === null && email === null) {
    return { outcome: 'no_contact', contact: null, filled: [], invalid: invalidValues };
  }
  const name = clip(input.name, CONTACT_LIMITS.nameMax);
  const city = clip(input.city, CONTACT_LIMITS.cityMax);

  // Only active text fields take a lead's free text.
  const textFieldIds = Object.keys(input.customText ?? {});
  const textFields =
    textFieldIds.length === 0
      ? []
      : await tx.contactCustomField.findMany({
          where: { id: { in: textFieldIds }, archivedAt: null, type: 'text' },
          select: { id: true, type: true, choices: true },
        });
  const custom: CustomValues = {};
  for (const field of textFields) {
    const checked = checkCustomValue(field, input.customText?.[field.id] ?? '');
    if (checked.ok && checked.value !== null) custom[field.id] = checked.value;
  }

  const matches = await tx.contact.findMany({
    where: {
      ...ACTIVE,
      OR: [...(phone === null ? [] : [{ phone }]), ...(email === null ? [] : [{ email }])],
    },
    orderBy: { id: 'asc' },
    take: 20,
  });
  const match =
    (phone === null ? undefined : matches.find((row) => row.phone === phone)) ??
    (email === null ? undefined : matches.find((row) => row.email === email));

  let contact: Contact;
  let outcome: 'created' | 'matched';
  const filled: string[] = [];
  if (match === undefined) {
    contact = await tx.contact.create({
      data: {
        businessId,
        name,
        phone,
        email,
        city,
        source: input.source,
        customFields: custom,
        createdByType: ctx.actorType,
        createdByUserId: ctx.userId ?? null,
      },
    });
    outcome = 'created';
    await addEvent(tx, contact.id, 'contact.created', {
      source: input.source,
      ...(input.createdData ?? {}),
    });
    await recordActivity(
      'contact.created',
      { type: 'contact', id: contact.id },
      null,
      { source: input.source },
      tx,
    );
  } else {
    outcome = 'matched';
    const changes: Record<string, { from: JsonValue; to: JsonValue }> = {};
    const data: { name?: string; phone?: string; email?: string; city?: string } = {};
    const fill = (field: 'name' | 'phone' | 'email' | 'city', value: string | null) => {
      if (value === null || match[field] !== null) return;
      data[field] = value;
      changes[field] = { from: null, to: value };
      filled.push(field);
    };
    fill('name', name);
    fill('phone', phone);
    fill('email', email);
    fill('city', city);
    const stored = storedValues(match);
    const customFields: CustomValues = { ...stored };
    for (const [id, value] of Object.entries(custom)) {
      if (stored[id] !== undefined) continue;
      customFields[id] = value;
      changes[id] = { from: null, to: value };
      filled.push(id);
    }
    contact =
      filled.length === 0
        ? match
        : await tx.contact.update({ where: { id: match.id }, data: { ...data, customFields } });
    if (filled.length > 0) {
      await addEvent(tx, contact.id, 'contact.updated', { changes, source: input.source });
      await recordActivity(
        'contact.updated',
        { type: 'contact', id: contact.id },
        null,
        { fields: filled, source: input.source },
        tx,
      );
    }
  }
  await flagDuplicates(tx, contact);

  for (const consent of input.consents ?? []) {
    const row = await tx.contactConsent.create({
      data: {
        businessId,
        contactId: contact.id,
        channel: consent.channel,
        status: 'granted',
        source: consent.source,
        wording: consent.wording.slice(0, 1000),
        ipAddress: consent.ipAddress ?? null,
        recordedByType: ctx.actorType,
        recordedByUserId: ctx.userId ?? null,
      },
    });
    await addEvent(tx, contact.id, 'consent.recorded', {
      channel: consent.channel,
      status: 'granted',
      source: consent.source,
    });
    await recordActivity(
      'contact.consent_recorded',
      { type: 'contact', id: contact.id },
      null,
      { consentId: row.id, channel: consent.channel, status: 'granted', source: consent.source },
      tx,
    );
  }
  return { outcome, contact, filled, invalid: invalidValues };
}

// ---- Filters -------------------------------------------------------------------------------------------

/** The list and export filters (contracts contactFiltersSchema / listContactsQuerySchema, parsed). */
export interface ContactFilterInput {
  q?: string | undefined;
  tag?: readonly string[] | undefined;
  source?: readonly string[] | undefined;
  leadStatus?: readonly string[] | undefined;
  city?: string | undefined;
  createdFrom?: string | undefined;
  createdTo?: string | undefined;
}

/** Escapes LIKE wildcards: a search for `50%` means the text "50%". */
function literal(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function dayParts(day: string): [number, number, number] {
  const [y, m, d] = day.split('-').map(Number);
  return [y ?? 0, m ?? 0, d ?? 0];
}

/**
 * The `AND` conditions of the contact list and the export (values of one filter OR, filters AND).
 * `createdFrom` / `createdTo` are calendar days in the business's timezone, both inclusive. A phone
 * search is normalised (spaces, dashes, +91) and also matched by its digits.
 */
export function contactFilterConditions(
  query: ContactFilterInput,
  facts: Pick<BusinessFacts, 'country' | 'timezone'>,
): object[] {
  const and: object[] = [];
  if (query.q !== undefined) {
    const q = query.q;
    const or: object[] = [
      { name: { contains: literal(q), mode: 'insensitive' } },
      { email: { contains: literal(q.toLowerCase()) } },
    ];
    if (/^[+0-9 ().-]+$/.test(q)) {
      const full = normalizePhone(q, facts.country);
      if (full !== null) or.push({ phone: full });
      const digits = q.replace(/\D/g, '').replace(/^0+/, '');
      if (digits.length >= 2) or.push({ phone: { contains: digits } });
    }
    and.push({ OR: or });
  }
  if (query.tag !== undefined) and.push({ tagLinks: { some: { tagId: { in: [...query.tag] } } } });
  if (query.source !== undefined) and.push({ source: { in: [...query.source] } });
  if (query.leadStatus !== undefined) and.push({ leadStatus: { in: [...query.leadStatus] } });
  if (query.city !== undefined) {
    and.push({ city: { equals: query.city, mode: 'insensitive' } });
  }
  if (query.createdFrom !== undefined) {
    and.push({ createdAt: { gte: zonedMidnight(...dayParts(query.createdFrom), facts.timezone) } });
  }
  if (query.createdTo !== undefined) {
    const [y, m, d] = dayParts(query.createdTo);
    // The day after, at local midnight (Date.UTC handles month and year ends).
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    and.push({
      createdAt: {
        lt: zonedMidnight(
          next.getUTCFullYear(),
          next.getUTCMonth() + 1,
          next.getUTCDate(),
          facts.timezone,
        ),
      },
    });
  }
  return and;
}

/** The latest consent record per contact and channel, for many contacts in one query. */
export async function latestConsentsOf(
  db: ContactsDb,
  contactIds: readonly string[],
): Promise<Map<string, { whatsapp: ContactConsent | null; email: ContactConsent | null }>> {
  const result = new Map<string, { whatsapp: ContactConsent | null; email: ContactConsent | null }>(
    contactIds.map((id) => [id, { whatsapp: null, email: null }]),
  );
  if (contactIds.length === 0) return result;
  const rows = await db.contactConsent.findMany({
    where: { contactId: { in: [...contactIds] }, channel: { in: ['whatsapp', 'email'] } },
    // The latest proof is the one recorded last (same rule as latestConsents).
    orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
  });
  for (const row of rows) {
    const entry = result.get(row.contactId);
    if (entry === undefined) continue;
    if (row.channel === 'whatsapp' && entry.whatsapp === null) entry.whatsapp = row;
    if (row.channel === 'email' && entry.email === null) entry.email = row;
  }
  return result;
}
