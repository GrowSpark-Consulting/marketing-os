/**
 * Mock handlers for contacts (contracts shared/contacts.ts; D19), the `contacts` group: the list
 * with its filters, one contact, create, edit, soft delete and restore, lead status, timeline,
 * notes, consent, tags, custom fields and duplicates. Another business's (or a deleted) contact is
 * 404; permissions follow the contract's header.
 *
 * Static routes (`…/contacts/tags`, `/fields`, `/duplicates`) come before `…/contacts/:contactId`.
 */
import {
  CUSTOM_FIELD_LIMIT,
  addContactNoteRequestSchema,
  consentHistorySchema,
  consentRecordSchema,
  contactListSchema,
  contactSchema,
  contactTagListSchema,
  contactTagSchema,
  contactTimelineEventSchema,
  contactTimelineSchema,
  createContactRequestSchema,
  createCustomFieldRequestSchema,
  customFieldListSchema,
  customFieldSchema,
  duplicateCountSchema,
  duplicateListSchema,
  duplicateSchema,
  eraseContactResponseSchema,
  listConsentsQuerySchema,
  listContactTagsQuerySchema,
  listContactsQuerySchema,
  listDuplicatesQuerySchema,
  listTimelineQuerySchema,
  recordConsentRequestSchema,
  renameTagRequestSchema,
  setLeadStatusRequestSchema,
  updateContactRequestSchema,
  updateCustomFieldRequestSchema,
  type ContactFilters,
} from '@marketing-os/contracts';
import { HttpResponse, delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import { actorFor, type MockActor } from './brain-state';
import {
  RESTORE_WINDOW_MS,
  activeFields,
  addTimelineEvent,
  calendarDayIn,
  flagDuplicates,
  getMockContactsData,
  normaliseMockPhone,
  pageOf,
  toContact,
  toCustomField,
  toDuplicate,
  toListItem,
  toTimelineEvent,
  type MockContactRecord,
  type MockContactsData,
  type MockCustomField,
} from './contacts-state';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness } from './db';
import {
  MockApiError,
  conflict,
  handle,
  noContent,
  notFound,
  ok,
  parseInput,
  readBody,
} from './respond';

const CONTACTS = `${API_BASE_URL}/api/v1/businesses/:businessId/contacts`;
const iso = () => new Date().toISOString();

function contactsContext(request: Request, businessId: string) {
  const db = getMockDb();
  const auth = authenticate(request, db);
  const { business, role } = requireBusiness(db, auth, businessId);
  return { db, auth, business, role, data: getMockContactsData(db) };
}

/** Query parameters with repeated keys as arrays (`?tag=a&tag=b`). */
function queryOf(request: Request): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of new URL(request.url).searchParams.entries()) {
    const existing = query[key];
    query[key] =
      existing === undefined
        ? value
        : Array.isArray(existing)
          ? [...existing, value]
          : [existing, value];
  }
  return query;
}

function invalid(path: string, code: string, message: string): MockApiError {
  return new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
    issues: [{ path, code, message }],
  });
}

/** An active contact of this business; deleted or another business's contact is 404. */
function findContact(data: MockContactsData, businessId: string, id: string): MockContactRecord {
  const contact = data.contacts.find(
    (entry) => entry.id === id && entry.businessId === businessId && entry.deletedAt === null,
  );
  if (contact === undefined) throw notFound('Contact not found.');
  return contact;
}

function phoneOf(value: string): string {
  const phone = normaliseMockPhone(value);
  if (phone === null) throw invalid('phone', 'invalid_phone', 'This is not a valid phone number.');
  return phone;
}

/** Tag IDs for names, creating the missing tags (case-insensitive match). */
export function tagIdsFor(
  data: MockContactsData,
  businessId: string,
  names: readonly string[],
): string[] {
  return names.map((name) => {
    const existing = data.tags.find(
      (tag) => tag.businessId === businessId && tag.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing) return existing.id;
    const tag = { id: uuidv7(), businessId, name, createdAt: iso() };
    data.tags.push(tag);
    return tag.id;
  });
}

/** Checks custom field values against their fields (400 on ['customFields', fieldId]). */
function checkCustomFields(
  data: MockContactsData,
  businessId: string,
  values: Record<string, string | number | null>,
): void {
  const fields = activeFields(data, businessId);
  for (const [fieldId, value] of Object.entries(values)) {
    const field = fields.find((entry) => entry.id === fieldId);
    const path = `customFields.${fieldId}`;
    if (field === undefined) throw invalid(path, 'unknown_field', 'There is no such field.');
    if (value === null) continue;
    const okType =
      (field.type === 'text' && typeof value === 'string') ||
      (field.type === 'number' && typeof value === 'number') ||
      (field.type === 'date' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) ||
      (field.type === 'single_choice' && field.choices.some((choice) => choice.id === value));
    if (!okType) throw invalid(path, 'invalid_value', `This value does not fit ${field.label}.`);
  }
}

function applyCustomFields(
  contact: MockContactRecord,
  values: Record<string, string | number | null>,
): string[] {
  const changed: string[] = [];
  for (const [fieldId, value] of Object.entries(values)) {
    if ((contact.customFields[fieldId] ?? null) === value) continue;
    changed.push(fieldId);
    if (value === null) {
      contact.customFields = Object.fromEntries(
        Object.entries(contact.customFields).filter(([id]) => id !== fieldId),
      );
    } else {
      contact.customFields[fieldId] = value;
    }
  }
  return changed;
}

/** The list's filters; the export uses the same rule (contact-imports.ts). */
export function matchesFilters(
  contact: MockContactRecord,
  business: MockBusiness,
  query: ContactFilters,
): boolean {
  if (query.q !== undefined) {
    const needle = query.q.toLowerCase();
    const phone = normaliseMockPhone(query.q);
    const hit =
      (contact.name?.toLowerCase().includes(needle) ?? false) ||
      (contact.email?.includes(needle) ?? false) ||
      (contact.phone?.includes(phone ?? query.q.replace(/[\s().-]/g, '')) ?? false);
    if (!hit) return false;
  }
  if (query.tag && !query.tag.some((id) => contact.tagIds.includes(id))) return false;
  if (query.source && !query.source.includes(contact.source)) return false;
  if (query.leadStatus && !query.leadStatus.includes(contact.leadStatus)) return false;
  if (query.city !== undefined && contact.city?.toLowerCase() !== query.city.toLowerCase()) {
    return false;
  }
  const day = calendarDayIn(contact.createdAt, business.timezone);
  if (query.createdFrom !== undefined && day < query.createdFrom) return false;
  if (query.createdTo !== undefined && day > query.createdTo) return false;
  return true;
}

function findField(data: MockContactsData, businessId: string, id: string): MockCustomField {
  const field = data.fields.find(
    (entry) => entry.id === id && entry.businessId === businessId && entry.archivedAt === null,
  );
  if (field === undefined) throw notFound('Field not found.');
  return field;
}

function save<T>(value: T): T {
  saveMockDb();
  return value;
}

export const contactHandlers = [
  // ---- Tags ----
  http.get(`${CONTACTS}/tags`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business } = contactsContext(request, String(params.businessId));
      const query = parseInput(listContactTagsQuerySchema, queryOf(request));
      const tags = data.tags
        .filter((tag) => tag.businessId === business.id)
        .filter(
          (tag) =>
            query.q === undefined || tag.name.toLowerCase().startsWith(query.q.toLowerCase()),
        )
        .sort((a, b) => a.name.localeCompare(b.name));
      const { page, nextCursor } = pageOf(tags, query.cursor, query.limit);
      return ok(contactTagListSchema, {
        data: page.map((tag) => ({
          id: tag.id,
          name: tag.name,
          contactCount: data.contacts.filter(
            (contact) => contact.deletedAt === null && contact.tagIds.includes(tag.id),
          ).length,
          createdAt: tag.createdAt,
        })),
        nextCursor,
      });
    }),
  ),

  http.patch(`${CONTACTS}/tags/:tagId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business, role } = contactsContext(request, String(params.businessId));
      const tag = data.tags.find((t) => t.id === params.tagId && t.businessId === business.id);
      if (tag === undefined) throw notFound('Tag not found.');
      requirePermission(role, 'business.settings');
      const body = parseInput(renameTagRequestSchema, await readBody(request));
      const taken = data.tags.some(
        (t) =>
          t.businessId === business.id &&
          t.id !== tag.id &&
          t.name.toLowerCase() === body.name.toLowerCase(),
      );
      if (taken) throw conflict('tag_name_taken', 'Another tag has this name.');
      tag.name = body.name;
      return ok(
        contactTagSchema,
        save({
          id: tag.id,
          name: tag.name,
          contactCount: data.contacts.filter((c) => !c.deletedAt && c.tagIds.includes(tag.id))
            .length,
          createdAt: tag.createdAt,
        }),
      );
    }),
  ),

  http.delete(`${CONTACTS}/tags/:tagId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business, role } = contactsContext(request, String(params.businessId));
      const tag = data.tags.find((t) => t.id === params.tagId && t.businessId === business.id);
      if (tag === undefined) throw notFound('Tag not found.');
      requirePermission(role, 'business.settings');
      data.tags = data.tags.filter((t) => t.id !== tag.id);
      for (const contact of data.contacts) {
        contact.tagIds = contact.tagIds.filter((id) => id !== tag.id);
      }
      saveMockDb();
      return noContent();
    }),
  ),

  // ---- Custom fields ----
  http.get(`${CONTACTS}/fields`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business } = contactsContext(request, String(params.businessId));
      return ok(customFieldListSchema, {
        data: activeFields(data, business.id).map(toCustomField),
      });
    }),
  ),

  http.post(`${CONTACTS}/fields`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business, role } = contactsContext(request, String(params.businessId));
      requirePermission(role, 'business.settings');
      const body = parseInput(createCustomFieldRequestSchema, await readBody(request));
      const fields = activeFields(data, business.id);
      if (fields.length >= CUSTOM_FIELD_LIMIT) {
        throw conflict('custom_field_limit_reached', 'This business has 50 custom fields.');
      }
      if (fields.some((field) => field.label.toLowerCase() === body.label.toLowerCase())) {
        throw conflict('custom_field_name_taken', 'A field with this name exists.');
      }
      const now = iso();
      const field: MockCustomField = {
        id: uuidv7(),
        businessId: business.id,
        label: body.label,
        type: body.type,
        choices: (body.choices ?? []).map((label) => ({ id: uuidv7(), label })),
        position: fields.length,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      data.fields.push(field);
      return ok(customFieldSchema, save(toCustomField(field)), 201);
    }),
  ),

  http.patch(`${CONTACTS}/fields/:fieldId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business, role } = contactsContext(request, String(params.businessId));
      const field = findField(data, business.id, String(params.fieldId));
      requirePermission(role, 'business.settings');
      const body = parseInput(updateCustomFieldRequestSchema, await readBody(request));
      if (body.label !== undefined) {
        const taken = activeFields(data, business.id).some(
          (other) =>
            other.id !== field.id && other.label.toLowerCase() === body.label?.toLowerCase(),
        );
        if (taken) throw conflict('custom_field_name_taken', 'A field with this name exists.');
        field.label = body.label;
      }
      if (body.position !== undefined) field.position = body.position;
      if (body.choices !== undefined) {
        if (field.type !== 'single_choice') {
          throw invalid('choices', 'custom', 'Only single-choice fields have choices.');
        }
        const kept = new Set(body.choices.flatMap((choice) => choice.id ?? []));
        const removed = field.choices.filter((choice) => !kept.has(choice.id));
        const inUse = removed.some((choice) =>
          data.contacts.some((contact) => contact.customFields[field.id] === choice.id),
        );
        if (inUse) throw conflict('choice_in_use', 'Contacts still use a choice you removed.');
        field.choices = body.choices.map((choice) => ({
          id: choice.id ?? uuidv7(),
          label: choice.label,
        }));
      }
      field.updatedAt = iso();
      return ok(customFieldSchema, save(toCustomField(field)));
    }),
  ),

  http.delete(`${CONTACTS}/fields/:fieldId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business, role } = contactsContext(request, String(params.businessId));
      const field = findField(data, business.id, String(params.fieldId));
      requirePermission(role, 'business.settings');
      field.archivedAt = iso();
      saveMockDb();
      return noContent();
    }),
  ),

  // ---- Duplicates ----
  http.get(`${CONTACTS}/duplicates/count`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business } = contactsContext(request, String(params.businessId));
      const open = data.duplicates.filter(
        (d) => d.businessId === business.id && d.status === 'open',
      ).length;
      return ok(duplicateCountSchema, { open });
    }),
  ),

  http.get(`${CONTACTS}/duplicates`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business } = contactsContext(request, String(params.businessId));
      const query = parseInput(listDuplicatesQuerySchema, queryOf(request));
      const pairs = data.duplicates
        .filter((d) => d.businessId === business.id && d.status === query.status)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      const { page, nextCursor } = pageOf(pairs, query.cursor, query.limit);
      return ok(duplicateListSchema, {
        data: page.map((pair) => toDuplicate(data, pair)),
        nextCursor,
      });
    }),
  ),

  http.post(`${CONTACTS}/duplicates/:duplicateId/dismiss`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      const pair = data.duplicates.find(
        (d) => d.id === params.duplicateId && d.businessId === business.id,
      );
      if (pair === undefined) throw notFound('Duplicate not found.');
      requirePermission(role, 'drafts.write');
      return idempotent(request, auth, db, () => {
        if (pair.status === 'open') {
          const actor = actorFor(db, auth.userId);
          pair.status = 'dismissed';
          pair.dismissedAt = iso();
          pair.dismissedBy = actor;
          for (const id of pair.contactIds) {
            const contact = data.contacts.find((c) => c.id === id);
            if (contact) {
              addTimelineEvent(data, contact, 'duplicate.dismissed', actor, {
                duplicateId: pair.id,
              });
            }
          }
        }
        return ok(duplicateSchema, save(toDuplicate(data, pair)));
      });
    }),
  ),

  // ---- Contacts ----
  http.get(CONTACTS, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business } = contactsContext(request, String(params.businessId));
      const query = parseInput(listContactsQuerySchema, queryOf(request));
      const contacts = data.contacts
        .filter((c) => c.businessId === business.id && c.deletedAt === null)
        .filter((c) => matchesFilters(c, business, query))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      const { page, nextCursor } = pageOf(contacts, query.cursor, query.limit);
      return ok(contactListSchema, {
        data: page.map((contact) => toListItem(data, contact)),
        nextCursor,
      });
    }),
  ),

  http.post(CONTACTS, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      requirePermission(role, 'drafts.write');
      const body = parseInput(createContactRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const phone = body.phone === undefined ? null : phoneOf(body.phone);
        if (body.customFields) checkCustomFields(data, business.id, body.customFields);
        const actor = actorFor(db, auth.userId);
        const now = iso();
        const contact: MockContactRecord = {
          id: uuidv7(),
          businessId: business.id,
          name: body.name ?? null,
          phone,
          email: body.email?.toLowerCase() ?? null,
          city: body.city ?? null,
          source: 'manual',
          leadStatus: 'new',
          customerValue: null,
          tagIds: tagIdsFor(data, business.id, body.tags ?? []),
          customFields: {},
          consents: [],
          createdBy: actor,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        };
        if (body.customFields) applyCustomFields(contact, body.customFields);
        data.contacts.push(contact);
        addTimelineEvent(data, contact, 'contact.created', actor, { source: 'manual' });
        flagDuplicates(data, contact, actor);
        return ok(contactSchema, save(toContact(data, contact)), 201);
      });
    }),
  ),

  http.get(`${CONTACTS}/:contactId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business } = contactsContext(request, String(params.businessId));
      const contact = findContact(data, business.id, String(params.contactId));
      return ok(contactSchema, toContact(data, contact));
    }),
  ),

  http.patch(`${CONTACTS}/:contactId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      const contact = findContact(data, business.id, String(params.contactId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(updateContactRequestSchema, await readBody(request));
      const actor = actorFor(db, auth.userId);
      const next = {
        name: body.name === undefined ? contact.name : body.name,
        phone:
          body.phone === undefined
            ? contact.phone
            : body.phone === null
              ? null
              : phoneOf(body.phone),
        email: body.email === undefined ? contact.email : (body.email?.toLowerCase() ?? null),
        city: body.city === undefined ? contact.city : body.city,
      };
      if (next.phone === null && next.email === null) {
        throw invalid('phone', 'custom', 'A contact needs a phone number or an email.');
      }
      if (body.customFields) checkCustomFields(data, business.id, body.customFields);

      const changes: Record<string, { from: string | number | null; to: string | number | null }> =
        {};
      for (const key of ['name', 'phone', 'email', 'city'] as const) {
        if (next[key] !== contact[key]) changes[key] = { from: contact[key], to: next[key] };
      }
      Object.assign(contact, next);
      if (body.customFields) {
        for (const id of applyCustomFields(contact, body.customFields)) {
          changes[id] = { from: null, to: contact.customFields[id] ?? null };
        }
      }
      if (body.tags !== undefined) {
        const ids = tagIdsFor(data, business.id, body.tags);
        const name = (id: string) => data.tags.find((tag) => tag.id === id)?.name ?? '';
        for (const id of ids.filter((id) => !contact.tagIds.includes(id))) {
          addTimelineEvent(data, contact, 'tag.added', actor, { tag: name(id) });
        }
        for (const id of contact.tagIds.filter((id) => !ids.includes(id))) {
          addTimelineEvent(data, contact, 'tag.removed', actor, { tag: name(id) });
        }
        contact.tagIds = ids;
      }
      if (Object.keys(changes).length > 0) {
        addTimelineEvent(data, contact, 'contact.updated', actor, { changes });
      }
      contact.updatedAt = iso();
      if (changes.phone || changes.email) flagDuplicates(data, contact, actor);
      return ok(contactSchema, save(toContact(data, contact)));
    }),
  ),

  http.delete(`${CONTACTS}/:contactId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      const contact = findContact(data, business.id, String(params.contactId));
      requirePermission(role, 'contacts.delete');
      contact.deletedAt = iso();
      addTimelineEvent(data, contact, 'contact.deleted', actorFor(db, auth.userId), {});
      saveMockDb();
      return noContent();
    }),
  ),

  http.post(`${CONTACTS}/:contactId/erase`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      const contact = data.contacts.find(
        (c) => c.id === params.contactId && c.businessId === business.id,
      );
      if (contact === undefined) throw notFound('Contact not found.');
      requirePermission(role, 'business.owner');
      return idempotent(request, auth, db, () => {
        data.contacts = data.contacts.filter((c) => c.id !== contact.id);
        saveMockDb();
        return HttpResponse.json(
          eraseContactResponseSchema.parse({ jobId: '01950000-0000-7000-8000-000000009998' }),
          { status: 202 },
        );
      });
    }),
  ),

  http.post(`${CONTACTS}/:contactId/restore`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      const contact = data.contacts.find(
        (c) => c.id === params.contactId && c.businessId === business.id,
      );
      if (contact === undefined) throw notFound('Contact not found.');
      requirePermission(role, 'contacts.delete');
      return idempotent(request, auth, db, () => {
        if (contact.deletedAt !== null) {
          if (Date.now() - Date.parse(contact.deletedAt) > RESTORE_WINDOW_MS) {
            throw conflict('restore_window_passed', 'The 30-day undo window has passed.');
          }
          contact.deletedAt = null;
          addTimelineEvent(data, contact, 'contact.restored', actorFor(db, auth.userId), {});
        }
        return ok(contactSchema, save(toContact(data, contact)));
      });
    }),
  ),

  http.put(`${CONTACTS}/:contactId/lead-status`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      const contact = findContact(data, business.id, String(params.contactId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(setLeadStatusRequestSchema, await readBody(request));
      if (body.customerValue && body.customerValue.currency !== business.currency) {
        throw invalid('customerValue.currency', 'custom', `Use ${business.currency}.`);
      }
      const from = contact.leadStatus;
      contact.leadStatus = body.status;
      contact.customerValue = body.customerValue ?? null;
      contact.updatedAt = iso();
      addTimelineEvent(data, contact, 'lead_status.changed', actorFor(db, auth.userId), {
        from,
        to: body.status,
        ...(body.customerValue ? { customerValue: body.customerValue } : {}),
      });
      return ok(contactSchema, save(toContact(data, contact)));
    }),
  ),

  http.get(`${CONTACTS}/:contactId/timeline`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business } = contactsContext(request, String(params.businessId));
      const contact = findContact(data, business.id, String(params.contactId));
      const query = parseInput(listTimelineQuerySchema, queryOf(request));
      const events = data.timeline
        .filter((event) => event.contactId === contact.id)
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.id.localeCompare(a.id));
      const { page, nextCursor } = pageOf(events, query.cursor, query.limit);
      return ok(contactTimelineSchema, { data: page.map(toTimelineEvent), nextCursor });
    }),
  ),

  http.post(`${CONTACTS}/:contactId/notes`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      const contact = findContact(data, business.id, String(params.contactId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(addContactNoteRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const event = addTimelineEvent(data, contact, 'note.added', actorFor(db, auth.userId), {
          text: body.text,
        });
        return ok(contactTimelineEventSchema, save(toTimelineEvent(event)), 201);
      });
    }),
  ),

  http.get(`${CONTACTS}/:contactId/consents`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { data, business } = contactsContext(request, String(params.businessId));
      const contact = findContact(data, business.id, String(params.contactId));
      const query = parseInput(listConsentsQuerySchema, queryOf(request));
      const records = contact.consents
        .filter((record) => query.channel === undefined || record.channel === query.channel)
        .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || b.id.localeCompare(a.id));
      const { page, nextCursor } = pageOf(records, query.cursor, query.limit);
      return ok(consentHistorySchema, { data: page, nextCursor });
    }),
  ),

  http.post(`${CONTACTS}/:contactId/consents`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, data, business, role } = contactsContext(
        request,
        String(params.businessId),
      );
      const contact = findContact(data, business.id, String(params.contactId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(recordConsentRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const actor: MockActor = actorFor(db, auth.userId);
        const record = {
          id: uuidv7(),
          channel: body.channel,
          status: body.status,
          source: 'manual' as const,
          wording: body.wording,
          ipAddress: null,
          recordedAt: iso(),
          recordedBy: actor,
        };
        contact.consents.push(record);
        addTimelineEvent(data, contact, 'consent.recorded', actor, {
          channel: body.channel,
          status: body.status,
          source: 'manual',
        });
        return ok(consentRecordSchema, save(record), 201);
      });
    }),
  ),
];
