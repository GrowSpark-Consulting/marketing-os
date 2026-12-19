/**
 * Contacts core (Week 2 plan day 11; contracts shared/contacts.ts; D19; V1 plan 9.1, 9.2):
 *   GET    …/contacts                          list: search, filters (OR within one, AND across), newest first
 *   POST   …/contacts                          create (drafts.write), Idempotency-Key
 *   GET    …/contacts/{contactId}              one contact
 *   PATCH  …/contacts/{contactId}              edit (drafts.write); `tags` replaces the list
 *   DELETE …/contacts/{contactId}              soft delete (contacts.delete)
 *   POST   …/contacts/{contactId}/restore      within 30 days (contacts.delete)
 *   PUT    …/contacts/{contactId}/lead-status  (drafts.write)
 *   GET    …/contacts/{contactId}/timeline     newest first, paginated
 *   POST   …/contacts/{contactId}/notes        (drafts.write)
 *
 * A deleted contact, an erased one, an unknown ID and another business's contact are all 404
 * (rule 4). Writes run in serializable transactions (runSerializable retries serialization failures
 * with backoff), so two saves of the same phone at once still produce one duplicate flag. Every
 * write adds a timeline event (with values) and an activity entry (IDs and field names only).
 */
import {
  addContactNoteRequestSchema,
  contactListSchema,
  contactSchema,
  contactTimelineEventSchema,
  contactTimelineSchema,
  createContactRequestSchema,
  listContactsQuerySchema,
  listTimelineQuerySchema,
  setLeadStatusRequestSchema,
  updateContactRequestSchema,
} from '@marketing-os/contracts';
import { zonedMidnight } from '@marketing-os/ai';
import {
  ConflictError,
  getContext,
  NotFoundError,
  normalizePhone,
  recordActivity,
} from '@marketing-os/core';
import { runSerializable, type Contact, type TenantTransaction } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import {
  ACTIVE,
  addEvent,
  applyCustomValues,
  businessFacts,
  buildContact,
  CONTACT_RESTORE_WINDOW_MS,
  contactPhone,
  flagDuplicates,
  invalid,
  isUuid,
  resolveTags,
  storedValues,
  toListItems,
  toTimelineEvent,
  type ContactsDb,
  type EventData,
} from '../services/contacts.js';
import { memberNames } from './activity.js';
import type { RouteDependencies } from './deps.js';

type ContactParams = { contactId: string };

/** The active contact, or 404. */
export async function findActiveContact(db: ContactsDb, contactId: string): Promise<Contact> {
  if (!isUuid(contactId)) throw new NotFoundError();
  const row = await db.contact.findFirst({ where: { id: contactId, ...ACTIVE } });
  if (row === null) throw new NotFoundError();
  return row;
}

const entity = (id: string) => ({ type: 'contact', id });

/** Next calendar day, `YYYY-MM-DD` → [y, m, d]. */
function dayParts(day: string): [number, number, number] {
  const [y, m, d] = day.split('-').map(Number);
  return [y ?? 0, m ?? 0, d ?? 0];
}

/** Escapes LIKE wildcards: a search for `50%` means the text "50%". */
function literal(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// ---- List --------------------------------------------------------------------------------------------

export const listContactsHandler: RequestHandler = async (req, res) => {
  const query = parseInput(listContactsQuerySchema, req.query);
  const db = getContext().db;
  if (query.cursor !== undefined && !isUuid(query.cursor)) {
    throw invalid('cursor', 'invalid_cursor', 'Invalid cursor');
  }
  const facts = await businessFacts(db);
  const and: object[] = [];
  if (query.q !== undefined) {
    const q = query.q;
    const or: object[] = [
      { name: { contains: literal(q), mode: 'insensitive' } },
      { email: { contains: literal(q.toLowerCase()) } },
    ];
    // A phone typed with spaces, dashes or +91: the full number, or its digits inside the E.164 value.
    if (/^[+0-9 ().-]+$/.test(q)) {
      const full = normalizePhone(q, facts.country);
      if (full !== null) or.push({ phone: full });
      const digits = q.replace(/\D/g, '').replace(/^0+/, '');
      if (digits.length >= 2) or.push({ phone: { contains: digits } });
    }
    and.push({ OR: or });
  }
  if (query.tag !== undefined) and.push({ tagLinks: { some: { tagId: { in: query.tag } } } });
  if (query.source !== undefined) and.push({ source: { in: query.source } });
  if (query.leadStatus !== undefined) and.push({ leadStatus: { in: query.leadStatus } });
  if (query.city !== undefined) {
    and.push({ city: { equals: query.city, mode: 'insensitive' } });
  }
  if (query.createdFrom !== undefined) {
    and.push({ createdAt: { gte: zonedMidnight(...dayParts(query.createdFrom), facts.timezone) } });
  }
  if (query.createdTo !== undefined) {
    const [y, m, d] = dayParts(query.createdTo);
    // The day after, at local midnight (zonedMidnight handles month and year ends through Date.UTC).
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
  const rows = await db.contact.findMany({
    where: {
      ...ACTIVE,
      ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
      AND: and,
    },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  sendJson(res, contactListSchema, {
    data: await toListItems(db, page),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  });
};

// ---- Create ------------------------------------------------------------------------------------------

export function createContactHandler(): RequestHandler {
  return async (req, res) => {
    const body = parseInput(createContactRequestSchema, req.body);
    const ctx = getContext();
    const facts = await businessFacts(ctx.db);
    const phone = body.phone === undefined ? null : contactPhone(body.phone, facts.country);
    const email = body.email ?? null;
    const row = await runSerializable(ctx.db, async (tx) => {
      const { values } = await applyCustomValues(tx, {}, body.customFields ?? {});
      const contact = await tx.contact.create({
        data: {
          businessId: ctx.requireBusinessId(),
          name: body.name ?? null,
          phone,
          email,
          city: body.city ?? null,
          source: 'manual',
          customFields: values,
          createdByType: ctx.actorType,
          createdByUserId: ctx.userId ?? null,
        },
      });
      await addEvent(tx, contact.id, 'contact.created', { source: 'manual' });
      const tags = await resolveTags(tx, body.tags ?? []);
      for (const tag of tags.values()) {
        await tx.contactTagLink.create({
          data: { businessId: ctx.requireBusinessId(), contactId: contact.id, tagId: tag.id },
        });
        await addEvent(tx, contact.id, 'tag.added', { tag: tag.name });
      }
      await flagDuplicates(tx, contact);
      await recordActivity('contact.created', entity(contact.id), null, { source: 'manual' }, tx);
      return contact;
    });
    sendJson(res, contactSchema, await buildContact(ctx.db, row), 201);
  };
}

// ---- Read --------------------------------------------------------------------------------------------

export const getContactHandler: RequestHandler<ContactParams> = async (req, res) => {
  const db = getContext().db;
  const row = await findActiveContact(db, req.params.contactId);
  sendJson(res, contactSchema, await buildContact(db, row));
};

// ---- Update ------------------------------------------------------------------------------------------

/** Replaces the contact's tags with `names`; adds tag.added / tag.removed events. */
async function replaceTags(
  tx: TenantTransaction,
  contactId: string,
  names: readonly string[],
): Promise<boolean> {
  const current = await tx.contactTagLink.findMany({
    where: { contactId },
    select: { id: true, tagId: true, tag: { select: { name: true, nameKey: true } } },
  });
  const wanted = await resolveTags(tx, names);
  const keep = new Set([...wanted.values()].map((tag) => tag.id));
  const have = new Set(current.map((link) => link.tagId));
  let changed = false;
  for (const link of current) {
    if (keep.has(link.tagId)) continue;
    await tx.contactTagLink.delete({ where: { id: link.id } });
    await addEvent(tx, contactId, 'tag.removed', { tag: link.tag.name });
    changed = true;
  }
  for (const tag of wanted.values()) {
    if (have.has(tag.id)) continue;
    await tx.contactTagLink.create({
      data: { businessId: getContext().requireBusinessId(), contactId, tagId: tag.id },
    });
    await addEvent(tx, contactId, 'tag.added', { tag: tag.name });
    changed = true;
  }
  return changed;
}

export function updateContactHandler(): RequestHandler<ContactParams> {
  return async (req, res) => {
    const body = parseInput(updateContactRequestSchema, req.body);
    const ctx = getContext();
    const facts = await businessFacts(ctx.db);
    const phone =
      body.phone === undefined || body.phone === null
        ? body.phone
        : contactPhone(body.phone, facts.country);
    const row = await runSerializable(ctx.db, async (tx) => {
      const before = await findActiveContact(tx, req.params.contactId);
      const next = {
        name: body.name === undefined ? before.name : body.name,
        phone: phone === undefined ? before.phone : phone,
        email: body.email === undefined ? before.email : body.email,
        city: body.city === undefined ? before.city : body.city,
      };
      if (next.phone === null && next.email === null) {
        throw invalid(
          'phone',
          'phone_or_email_required',
          'A contact needs a phone number or an email',
        );
      }
      const changes: EventData = {};
      for (const key of ['name', 'phone', 'email', 'city'] as const) {
        if (before[key] !== next[key]) changes[key] = { from: before[key], to: next[key] };
      }
      const custom = await applyCustomValues(tx, storedValues(before), body.customFields ?? {});
      Object.assign(changes, custom.changed);
      const fields = Object.keys(changes);
      const tagsChanged =
        body.tags === undefined ? false : await replaceTags(tx, before.id, body.tags);
      if (fields.length === 0 && !tagsChanged) return before;

      const contact =
        fields.length === 0
          ? await tx.contact.update({ where: { id: before.id }, data: { updatedAt: new Date() } })
          : await tx.contact.update({
              where: { id: before.id },
              data: { ...next, customFields: custom.values },
            });
      if (fields.length > 0) await addEvent(tx, contact.id, 'contact.updated', { changes });
      if (before.phone !== contact.phone || before.email !== contact.email) {
        await flagDuplicates(tx, contact);
      }
      await recordActivity(
        'contact.updated',
        entity(contact.id),
        null,
        { fields, tagsChanged },
        tx,
      );
      return contact;
    });
    sendJson(res, contactSchema, await buildContact(ctx.db, row));
  };
}

// ---- Delete and restore -----------------------------------------------------------------------------

export function deleteContactHandler(deps: RouteDependencies): RequestHandler<ContactParams> {
  return async (req, res) => {
    const ctx = getContext();
    await runSerializable(ctx.db, async (tx) => {
      const contact = await findActiveContact(tx, req.params.contactId);
      await tx.contact.update({ where: { id: contact.id }, data: { deletedAt: deps.now() } });
      await addEvent(tx, contact.id, 'contact.deleted');
      await recordActivity('contact.deleted', entity(contact.id), null, {}, tx);
    });
    sendNoContent(res);
  };
}

export function restoreContactHandler(deps: RouteDependencies): RequestHandler<ContactParams> {
  return async (req, res) => {
    const ctx = getContext();
    if (!isUuid(req.params.contactId)) throw new NotFoundError();
    const row = await runSerializable(ctx.db, async (tx) => {
      // An erased (or erase-requested) contact is gone for good: 404.
      const contact = await tx.contact.findFirst({
        where: { id: req.params.contactId, eraseRequestedAt: null },
      });
      if (contact === null) throw new NotFoundError();
      if (contact.deletedAt === null) return contact;
      if (deps.now().getTime() - contact.deletedAt.getTime() > CONTACT_RESTORE_WINDOW_MS) {
        throw new ConflictError('The 30 days to restore this contact have passed.', {
          details: { reason: 'restore_window_passed' },
        });
      }
      const restored = await tx.contact.update({
        where: { id: contact.id },
        data: { deletedAt: null },
      });
      await addEvent(tx, restored.id, 'contact.restored');
      await flagDuplicates(tx, restored);
      await recordActivity('contact.restored', entity(restored.id), null, {}, tx);
      return restored;
    });
    sendJson(res, contactSchema, await buildContact(ctx.db, row));
  };
}

// ---- Lead status -------------------------------------------------------------------------------------

export function setLeadStatusHandler(deps: RouteDependencies): RequestHandler<ContactParams> {
  return async (req, res) => {
    const body = parseInput(setLeadStatusRequestSchema, req.body);
    const ctx = getContext();
    const facts = await businessFacts(ctx.db);
    const value = body.customerValue;
    if (value !== undefined && value.currency !== facts.currency) {
      throw invalid(
        'customerValue.currency',
        'currency_mismatch',
        `Use the business currency (${facts.currency})`,
      );
    }
    const row = await runSerializable(ctx.db, async (tx) => {
      const before = await findActiveContact(tx, req.params.contactId);
      const beforeValue =
        before.customerValueMinor === null ? null : Number(before.customerValueMinor);
      if (before.leadStatus === body.status && beforeValue === (value?.amountMinor ?? null)) {
        return before;
      }
      const becomesCustomer = body.status === 'customer' && before.leadStatus !== 'customer';
      const contact = await tx.contact.update({
        where: { id: before.id },
        data: {
          leadStatus: body.status,
          customerValueMinor: value === undefined ? null : BigInt(value.amountMinor),
          customerValueCurrency: value === undefined ? null : value.currency,
          customerSince:
            body.status !== 'customer' ? null : becomesCustomer ? deps.now() : before.customerSince,
        },
      });
      await addEvent(tx, contact.id, 'lead_status.changed', {
        from: before.leadStatus,
        to: body.status,
        ...(value === undefined
          ? {}
          : { customerValue: { amountMinor: value.amountMinor, currency: value.currency } }),
      });
      await recordActivity(
        'contact.lead_status_changed',
        entity(contact.id),
        null,
        { from: before.leadStatus, to: body.status },
        tx,
      );
      return contact;
    });
    sendJson(res, contactSchema, await buildContact(ctx.db, row));
  };
}

// ---- Timeline and notes ------------------------------------------------------------------------------

export const listTimelineHandler: RequestHandler<ContactParams> = async (req, res) => {
  const query = parseInput(listTimelineQuerySchema, req.query);
  const db = getContext().db;
  const contact = await findActiveContact(db, req.params.contactId);
  const rows = await db.contactEvent.findMany({
    where: {
      contactId: contact.id,
      ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
    },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const names = await memberNames(
    page.flatMap((row) => (row.actorUserId === null ? [] : [row.actorUserId])),
  );
  sendJson(res, contactTimelineSchema, {
    data: page.map((row) => toTimelineEvent(row, names)),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  });
};

export function addNoteHandler(): RequestHandler<ContactParams> {
  return async (req, res) => {
    const body = parseInput(addContactNoteRequestSchema, req.body);
    const ctx = getContext();
    const event = await runSerializable(ctx.db, async (tx) => {
      const contact = await findActiveContact(tx, req.params.contactId);
      const added = await addEvent(tx, contact.id, 'note.added', { text: body.text });
      await recordActivity('contact.note_added', entity(contact.id), null, {}, tx);
      return added;
    });
    const names = await memberNames(event.actorUserId === null ? [] : [event.actorUserId]);
    sendJson(res, contactTimelineEventSchema, toTimelineEvent(event, names), 201);
  };
}
