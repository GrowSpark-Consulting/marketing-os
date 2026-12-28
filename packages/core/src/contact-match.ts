/**
 * The one find-or-create path for contacts (V1 plan 9.1: one person per business; D19, D24, D26).
 * Imports, Meta leads and website forms (through packages/gateway website-leads.ts, D33) all go through
 * `findOrCreateContacts`, so they normalise, match, fill and flag duplicates in exactly the same way:
 *
 * - **An enquiry** (a lead or a form submission): `findOrCreateContact`. One person, raw values in.
 *   On top of the shared path it applies the returning-lead rules (Lost → New) and records the
 *   consent the person gave.
 * - **An import batch**: `findOrCreateContacts` with values already read from the file (the same
 *   `normalizeContact…` helpers) and the import's match rule. An import is not an enquiry: it never
 *   changes the lead status of an existing contact.
 *
 * Shared rules:
 * - Phone to E.164 in the business's country (also when written with its country code but no `+`),
 *   email trimmed and lower-cased, text in NFC with single spaces.
 * - Match among active contacts on the phone first, then the email; earlier values of the same call
 *   count too. Only empty fields are filled, nothing is overwritten, two contacts are never merged.
 * - Phone of one contact and email of another: the phone match is used and the pair is flagged.
 * - **Touch** (D34): every person of a call gets one touch, new or matched, and with it their first and last touch.
 *   `touch` is required, so no source can forget where its people came from. The caller puts the same touch in its
 *   timeline entry (`touchData`).
 * - Consent is only ever a `granted` record with the exact wording (`grantConsents`); a phone is not
 *   WhatsApp consent and an email is not email consent.
 *
 * Always call these inside `runSerializable(ctx.db, (tx) => …)` (@marketing-os/db), together with
 * everything else the submission writes: two submissions of a new person at the same moment then make
 * one contact, and a retry repeats all of it.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  CONTACT_LIMITS,
  type ConsentChannel,
  type ContactImportMatchRule,
  type ContactSource,
  type LeadStatus,
} from '@marketing-os/contracts';
import type { ConsentSource, Contact, TenantTransaction } from '@marketing-os/db';
import { recordActivity } from './activity.js';
import {
  ACTIVE,
  actorNow,
  addEvent,
  businessFacts,
  checkCustomValue,
  cleanContactText,
  flagDuplicates,
  latestConsentsOf,
  normalizeContactEmail,
  normalizeContactPhone,
  storedValues,
  type CustomValues,
  type EventData,
} from './contacts.js';
import { touchRow, type TouchFacts } from './contact-touches.js';
import { getContext } from './context.js';

// ---- Match or create -------------------------------------------------------------------------------------

/** One person's normalised values. At least a phone or an email. */
export interface ContactValues {
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  custom: CustomValues;
  /** For a new contact only (an import's column); default New. */
  leadStatus?: LeadStatus | null;
  /** For a new customer only, in the business currency's minor units. */
  customerValueMinor?: number | null;
}

export interface FindOrCreateContactsOptions {
  /** What brought these people in. Its `ref` is stored once per contact. */
  touch: TouchFacts;
  /** The source of new contacts. */
  source: ContactSource;
  /** What to do with an existing contact (D24). Default `fill_empty`. */
  matchRule?: ContactImportMatchRule;
  /** Of these existing contacts, the ones always filled, whatever the rule (an import's own). */
  alwaysFill?: (contactIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Extra data for `contact.created` (IDs only, e.g. `{ leadId }`). */
  createdData?: EventData;
  /** The business currency, for `customerValueMinor`. */
  currency?: string;
  /** When it happened (timeline, customer since). Default: now. */
  at?: Date;
}

/** A contact as it is after the call. */
export interface MatchedContact {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  customFields: CustomValues;
  leadStatus: LeadStatus;
  isNew: boolean;
  /** Fields filled on an existing contact: name, phone, email, city, custom field IDs. */
  filled: Set<string>;
  /** This call raised a new possible duplicate of this contact. */
  duplicateFlagged: boolean;
  /** The touch of this call (also when it was stored before); null for a contact that was skipped. */
  touchId: string | null;
}

export interface ContactMatch {
  outcome: 'created' | 'created_duplicate' | 'matched' | 'skipped';
  contact: MatchedContact;
  /** Matched a contact that is always filled: made by this call, or named by `alwaysFill`. */
  own: boolean;
  /** The first values of this call to reach this existing contact. */
  first: boolean;
  /** Received, but the contact already has another one: kept as it was. */
  kept: ('phone' | 'email')[];
  /** The phone matched this contact and the email another one: the pair is flagged for review. */
  flaggedPair: boolean;
}

interface Target extends MatchedContact {
  own: boolean;
  touched: boolean;
  needsFlag: boolean;
  customerValueMinor: number | null;
}

function fill(target: Target, values: ContactValues): ('phone' | 'email')[] {
  const kept: ('phone' | 'email')[] = [];
  for (const key of ['name', 'city', 'phone', 'email'] as const) {
    const value = values[key];
    if (value === null) continue;
    if (target[key] === null) {
      target[key] = value;
      target.filled.add(key);
      if (key === 'phone' || key === 'email') target.needsFlag = true;
    } else if (target[key] !== value && (key === 'phone' || key === 'email')) {
      kept.push(key);
    }
  }
  for (const [id, value] of Object.entries(values.custom)) {
    if (target.customFields[id] !== undefined) continue;
    target.customFields[id] = value;
    target.filled.add(id);
  }
  target.touched = true;
  return kept;
}

/**
 * Finds or creates a contact for each of `people`, in order, and writes the contacts, their
 * `contact.created` events and the duplicate flags. The caller adds what is its own: tags, consent,
 * its timeline entry, the activity log. Results are in the order of `people`.
 */
export async function findOrCreateContacts(
  tx: TenantTransaction,
  people: readonly ContactValues[],
  options: FindOrCreateContactsOptions,
): Promise<ContactMatch[]> {
  const businessId = getContext().requireBusinessId();
  const actor = actorNow();
  const rule = options.matchRule ?? 'fill_empty';

  const phones = [...new Set(people.flatMap((p) => (p.phone === null ? [] : [p.phone])))];
  const emails = [...new Set(people.flatMap((p) => (p.email === null ? [] : [p.email])))];
  const existing: Contact[] =
    phones.length + emails.length === 0
      ? []
      : await tx.contact.findMany({
          where: {
            ...ACTIVE,
            OR: [
              ...(phones.length === 0 ? [] : [{ phone: { in: phones } }]),
              ...(emails.length === 0 ? [] : [{ email: { in: emails } }]),
            ],
          },
          orderBy: { id: 'asc' },
        });
  const own =
    existing.length === 0 || options.alwaysFill === undefined
      ? new Set<string>()
      : await options.alwaysFill(existing.map((contact) => contact.id));

  // The oldest contact wins a phone or an email that several have.
  const byPhone = new Map<string, Target>();
  const byEmail = new Map<string, Target>();
  const targets: Target[] = [];
  const register = (target: Target) => {
    targets.push(target);
    if (target.phone !== null && !byPhone.has(target.phone)) byPhone.set(target.phone, target);
    if (target.email !== null && !byEmail.has(target.email)) byEmail.set(target.email, target);
  };
  for (const contact of existing) {
    register({
      id: contact.id,
      name: contact.name,
      phone: contact.phone,
      email: contact.email,
      city: contact.city,
      customFields: storedValues(contact),
      leadStatus: contact.leadStatus,
      isNew: false,
      filled: new Set(),
      duplicateFlagged: false,
      touchId: null,
      own: own.has(contact.id),
      touched: false,
      needsFlag: false,
      customerValueMinor: null,
    });
  }
  const create = (values: ContactValues, needsFlag: boolean): Target => {
    const target: Target = {
      id: randomUUIDv7(),
      name: values.name,
      phone: values.phone,
      email: values.email,
      city: values.city,
      customFields: { ...values.custom },
      leadStatus: values.leadStatus ?? 'new',
      isNew: true,
      filled: new Set(),
      duplicateFlagged: false,
      touchId: randomUUIDv7(),
      own: true,
      touched: true,
      needsFlag,
      customerValueMinor: values.customerValueMinor ?? null,
    };
    register(target);
    return target;
  };

  const pairs: { target: Target; a: string; b: string; email: string }[] = [];
  const results = people.map((values): ContactMatch => {
    if (values.phone === null && values.email === null) {
      throw new Error('A contact needs a phone or an email.');
    }
    const phoneMatch = values.phone === null ? undefined : byPhone.get(values.phone);
    const emailMatch = values.email === null ? undefined : byEmail.get(values.email);
    const match = phoneMatch ?? emailMatch;
    const plain = { own: false, first: false, kept: [], flaggedPair: false };
    if (match === undefined) {
      return { ...plain, outcome: 'created', contact: create(values, false) };
    }
    if (match.own) {
      return { ...plain, outcome: 'matched', contact: match, own: true, kept: fill(match, values) };
    }
    if (rule === 'skip') return { ...plain, outcome: 'skipped', contact: match };
    if (rule === 'create_duplicate') {
      return { ...plain, outcome: 'created_duplicate', contact: create(values, true) };
    }
    const first = !match.touched;
    const emailBefore = match.email;
    const kept = fill(match, values);
    const flaggedPair = emailMatch !== undefined && emailMatch !== match;
    if (flaggedPair && values.email !== null) {
      if (emailBefore === null) match.needsFlag = true;
      else pairs.push({ target: match, a: match.id, b: emailMatch.id, email: values.email });
    }
    return { outcome: 'matched', contact: match, own: false, first, kept, flaggedPair };
  });

  const created = targets.filter((t) => t.isNew);
  if (created.length > 0) {
    await tx.contact.createMany({
      data: created.map((t) => ({
        id: t.id,
        businessId,
        name: t.name,
        phone: t.phone,
        email: t.email,
        city: t.city,
        source: options.source,
        leadStatus: t.leadStatus,
        ...(t.leadStatus === 'customer'
          ? {
              customerValueMinor: BigInt(t.customerValueMinor ?? 0),
              customerValueCurrency: options.currency ?? null,
              customerSince: options.at ?? new Date(),
              customerFirstTouchId: t.touchId,
              customerLastTouchId: t.touchId,
            }
          : {}),
        // The touch itself follows below: the keys are checked at the end of the transaction.
        firstTouchId: t.touchId,
        lastTouchId: t.touchId,
        customFields: t.customFields,
        createdByType: actor.type,
        createdByUserId: actor.userId,
      })),
    });
    await tx.contactEvent.createMany({
      data: created.map((t) => ({
        businessId,
        contactId: t.id,
        type: 'contact.created',
        actorType: actor.type,
        actorUserId: actor.userId,
        data: { source: options.source, ...(options.createdData ?? {}) },
        ...(options.at === undefined ? {} : { occurredAt: options.at }),
      })),
    });
  }
  const pointers = await touchExisting(
    tx,
    existing.filter((contact) => targets.some((t) => t.id === contact.id && t.touched)),
    options.touch,
  );
  for (const t of targets) {
    if (t.isNew || !t.touched) continue;
    const pointer = pointers.get(t.id);
    t.touchId = pointer?.touchId ?? null;
    if (t.filled.size === 0 && pointer?.moved === undefined) continue;
    await tx.contact.update({
      where: { id: t.id },
      data: {
        ...(t.filled.has('name') ? { name: t.name } : {}),
        ...(t.filled.has('phone') ? { phone: t.phone } : {}),
        ...(t.filled.has('email') ? { email: t.email } : {}),
        ...(t.filled.has('city') ? { city: t.city } : {}),
        customFields: t.customFields,
        ...pointer?.moved,
      },
    });
  }
  const added = targets.filter(
    (t) => t.touchId !== null && (t.isNew || pointers.get(t.id)?.isNew === true),
  );
  if (added.length > 0) {
    await tx.contactTouch.createMany({
      data: added.map((t) => touchRow(businessId, t.id, t.touchId ?? '', options.touch)),
    });
  }

  for (const t of targets) {
    if (!t.needsFlag) continue;
    const raised = await flagDuplicates(tx, { id: t.id, phone: t.phone, email: t.email });
    if (raised > 0) t.duplicateFlagged = true;
  }
  for (const { target, ...pair } of pairs) {
    if (await flagPair(tx, pair)) target.duplicateFlagged = true;
  }
  return results;
}

interface TouchPointer {
  touchId: string;
  /** False: this event was stored for this contact before. */
  isNew: boolean;
  /** The contact's first or last touch changes: by when it happened, not by when it reached us. */
  moved?: { firstTouchId?: string; lastTouchId?: string };
}

/** The touch each of these existing contacts gets, and what it does to their first and last touch. */
async function touchExisting(
  tx: TenantTransaction,
  contacts: readonly Contact[],
  touch: TouchFacts,
): Promise<Map<string, TouchPointer>> {
  const result = new Map<string, TouchPointer>();
  if (contacts.length === 0) return result;
  const ends = contacts.flatMap((c) => [c.firstTouchId, c.lastTouchId]).filter((id) => id !== null);
  const [repeats, known] = await Promise.all([
    tx.contactTouch.findMany({
      where: {
        source: touch.source,
        ref: touch.ref,
        contactId: { in: contacts.map((contact) => contact.id) },
      },
      select: { id: true, contactId: true },
    }),
    tx.contactTouch.findMany({
      where: { id: { in: [...new Set(ends)] } },
      select: { id: true, occurredAt: true },
    }),
  ]);
  const repeated = new Map(repeats.map((row) => [row.contactId, row.id]));
  const at = new Map(known.map((row) => [row.id, row.occurredAt]));
  for (const contact of contacts) {
    const before = repeated.get(contact.id);
    if (before !== undefined) {
      result.set(contact.id, { touchId: before, isNew: false });
      continue;
    }
    const touchId = randomUUIDv7();
    const first = at.get(contact.firstTouchId ?? '');
    const last = at.get(contact.lastTouchId ?? '');
    const moved = {
      ...(first === undefined || touch.occurredAt < first ? { firstTouchId: touchId } : {}),
      ...(last === undefined || touch.occurredAt >= last ? { lastTouchId: touchId } : {}),
    };
    result.set(contact.id, {
      touchId,
      isNew: true,
      ...(Object.keys(moved).length === 0 ? {} : { moved }),
    });
  }
  return result;
}

/** Flags two contacts that one person's phone and email point at (once per pair, never merged). True: new. */
async function flagPair(
  tx: TenantTransaction,
  pair: { a: string; b: string; email: string },
): Promise<boolean> {
  const [a, b] = pair.a < pair.b ? [pair.a, pair.b] : [pair.b, pair.a];
  const existing = await tx.contactDuplicate.findFirst({ where: { contactAId: a, contactBId: b } });
  if (existing !== null) return false;
  const flag = await tx.contactDuplicate.create({
    data: {
      businessId: getContext().requireBusinessId(),
      contactAId: a,
      contactBId: b,
      matchedPhone: null,
      matchedEmail: pair.email,
    },
  });
  for (const [contactId, otherContactId] of [
    [a, b],
    [b, a],
  ] as const) {
    await addEvent(tx, contactId, 'duplicate.flagged', {
      duplicateId: flag.id,
      otherContactId,
      matchedOn: ['email'],
    });
  }
  return true;
}

// ---- Consent -----------------------------------------------------------------------------------------------

export interface ConsentGrant {
  contactId: string;
  channel: ConsentChannel;
  /** The exact wording the person agreed to. */
  wording: string;
  source: ConsentSource;
  ipAddress?: string | null;
  /** A website form (day 23): the page the box was on, and the browser. */
  pagePath?: string | null;
  userAgent?: string | null;
}

/**
 * Records consent as `granted`, with its timeline entry. `onlyWithoutRecord` (imports, D24): skipped
 * where the contact already has any record for the channel, so a file never overrides a withdrawal. A
 * person ticking a box themselves (a form, a lead) is newer proof and is always recorded.
 */
export async function grantConsents(
  tx: TenantTransaction,
  grants: readonly ConsentGrant[],
  options: { onlyWithoutRecord: boolean; at?: Date },
): Promise<{ id: string; contactId: string; channel: ConsentChannel }[]> {
  let wanted = [...grants];
  if (options.onlyWithoutRecord && wanted.length > 0) {
    const latest = await latestConsentsOf(tx, [...new Set(wanted.map((g) => g.contactId))]);
    wanted = wanted.filter((g) => latest.get(g.contactId)?.[g.channel] === null);
  }
  if (wanted.length === 0) return [];
  const businessId = getContext().requireBusinessId();
  const actor = actorNow();
  const rows = wanted.map((g) => ({
    id: randomUUIDv7(),
    businessId,
    contactId: g.contactId,
    channel: g.channel,
    status: 'granted' as const,
    source: g.source,
    wording: g.wording.slice(0, 1000),
    ipAddress: g.ipAddress ?? null,
    pagePath: g.pagePath ?? null,
    userAgent: g.userAgent ?? null,
    recordedByType: actor.type,
    recordedByUserId: actor.userId,
    ...(options.at === undefined ? {} : { recordedAt: options.at }),
  }));
  await tx.contactConsent.createMany({ data: rows });
  await tx.contactEvent.createMany({
    data: rows.map((row) => ({
      businessId,
      contactId: row.contactId,
      type: 'consent.recorded',
      actorType: actor.type,
      actorUserId: actor.userId,
      data: { channel: row.channel, status: 'granted', source: row.source },
      ...(options.at === undefined ? {} : { occurredAt: options.at }),
    })),
  });
  return rows.map((row) => ({ id: row.id, contactId: row.contactId, channel: row.channel }));
}

// ---- One enquiry (a lead or a form submission) ---------------------------------------------------------------

/** One consent the person gave explicitly (a ticked box with this exact wording). */
export interface GivenConsent {
  channel: ConsentChannel;
  /** The exact wording shown next to the box. */
  wording: string;
  /** `whatsapp`, `email`: said in that channel. `manual`: told to a teammate. */
  source: Exclude<ConsentSource, 'import'>;
  ipAddress?: string | null;
  pagePath?: string | null;
  userAgent?: string | null;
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
  /** What brought the person in (D34). */
  touch: TouchFacts;
}

export interface FindOrCreateContactResult {
  /** `no_contact`: neither a valid phone nor a valid email, so nothing was written. */
  outcome: 'created' | 'matched' | 'no_contact';
  contact: Contact | null;
  /** Fields filled on a matched contact (it had none): `name`, `phone`, `email`, `city`, custom field IDs. */
  filled: string[];
  /** Values received but not usable (they stay in the caller's timeline event, never on the contact). */
  invalid: ('phone' | 'email')[];
  /**
   * An existing contact enquired again: its lead status before and after (Lost becomes New; New,
   * Contacted and Customer stay). Null for a new contact. Use it to word the team's notification.
   */
  returning: { previousLeadStatus: LeadStatus; leadStatus: LeadStatus } | null;
  /** This enquiry raised a new possible duplicate of the contact, for review. */
  duplicateFlagged: boolean;
  /** Null only for `no_contact`. */
  touchId: string | null;
}

const clip = (value: string | null | undefined, max: number): string | null => {
  const text = cleanContactText(value ?? '');
  return text === '' ? null : text.slice(0, max);
};

/**
 * Finds the contact of an enquiry, or creates it (file comment). Beyond the shared rules:
 *
 * - An invalid phone or email is dropped and named in `invalid`; with neither, nothing is written.
 * - A new contact is New. A match keeps its lead status, except Lost → New: the person is back
 *   (timeline `lead_status.changed` with `cause: 're_enquired'`, and the activity log). A customer
 *   stays a customer. The caller always adds its own timeline entry (the form, the campaign).
 * - Consent: only what `consents` lists, as `granted`, with the exact wording. Nothing is inferred.
 * - The activity log gets IDs and field names only.
 */
export async function findOrCreateContact(
  tx: TenantTransaction,
  input: FindOrCreateContactInput,
): Promise<FindOrCreateContactResult> {
  const facts = await businessFacts(tx);
  const invalid: ('phone' | 'email')[] = [];
  const rawPhone = clip(input.phone, 40);
  const phone = rawPhone === null ? null : normalizeContactPhone(rawPhone, facts.country);
  if (rawPhone !== null && phone === null) invalid.push('phone');
  const rawEmail = clip(input.email, 254);
  const email = rawEmail === null ? null : normalizeContactEmail(rawEmail);
  if (rawEmail !== null && email === null) invalid.push('email');
  if (phone === null && email === null) {
    return {
      outcome: 'no_contact',
      contact: null,
      filled: [],
      invalid,
      returning: null,
      duplicateFlagged: false,
      touchId: null,
    };
  }

  // Only active text fields take an enquiry's free text.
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
    const checked = checkCustomValue(field, cleanContactText(input.customText?.[field.id] ?? ''));
    if (checked.ok && checked.value !== null) custom[field.id] = checked.value;
  }

  const [match] = await findOrCreateContacts(
    tx,
    [
      {
        name: clip(input.name, CONTACT_LIMITS.nameMax),
        phone,
        email,
        city: clip(input.city, CONTACT_LIMITS.cityMax),
        custom,
      },
    ],
    {
      source: input.source,
      touch: input.touch,
      ...(input.createdData === undefined ? {} : { createdData: input.createdData }),
    },
  );
  if (match === undefined) throw new Error('findOrCreateContacts returned nothing.');
  const { id, isNew, leadStatus } = match.contact;
  const entity = { type: 'contact', id };
  const filled = [...match.contact.filled];
  let returning: FindOrCreateContactResult['returning'] = null;

  if (isNew) {
    await recordActivity('contact.created', entity, null, { source: input.source }, tx);
  } else {
    if (filled.length > 0) {
      const after: Record<string, string | number | null> = {
        ...match.contact.customFields,
        name: match.contact.name,
        phone: match.contact.phone,
        email: match.contact.email,
        city: match.contact.city,
      };
      const changes = Object.fromEntries(
        filled.map((field) => [field, { from: null, to: after[field] ?? null }]),
      );
      await addEvent(tx, id, 'contact.updated', { changes, source: input.source });
      await recordActivity(
        'contact.updated',
        entity,
        null,
        { fields: filled, source: input.source },
        tx,
      );
    }
    returning = { previousLeadStatus: leadStatus, leadStatus };
    if (leadStatus === 'lost') {
      returning = { previousLeadStatus: 'lost', leadStatus: 'new' };
      const change = { from: 'lost', to: 'new', cause: 're_enquired' };
      await tx.contact.update({ where: { id }, data: { leadStatus: 'new' } });
      await addEvent(tx, id, 'lead_status.changed', change, 'Re-enquired');
      await recordActivity(
        'contact.lead_status_changed',
        entity,
        null,
        { ...change, source: input.source },
        tx,
      );
    }
  }

  const granted = await grantConsents(
    tx,
    (input.consents ?? []).map((consent) => ({ ...consent, contactId: id })),
    { onlyWithoutRecord: false },
  );
  for (const [i, consent] of granted.entries()) {
    await recordActivity(
      'contact.consent_recorded',
      entity,
      null,
      {
        consentId: consent.id,
        channel: consent.channel,
        status: 'granted',
        source: input.consents?.[i]?.source ?? input.source,
      },
      tx,
    );
  }

  const contact = await tx.contact.findFirst({ where: { id } });
  if (contact === null) throw new Error('The contact just written is missing.');
  const { duplicateFlagged, touchId } = match.contact;
  return {
    outcome: isNew ? 'created' : 'matched',
    contact,
    filled,
    invalid,
    returning,
    duplicateFlagged,
    touchId,
  };
}
