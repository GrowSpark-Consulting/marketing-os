/**
 * Contact tags and custom field definitions (Week 2 plan day 11; contracts shared/contacts.ts; D19):
 *   GET    …/contacts/tags              alphabetical, `q` prefix, counts of active contacts (any member)
 *   PATCH  …/contacts/tags/{tagId}      rename (business.settings)
 *   DELETE …/contacts/tags/{tagId}      removed from every contact (business.settings)
 *   GET    …/contacts/fields            active fields by position, not paginated (any member)
 *   POST   …/contacts/fields            (business.settings) at most 50 active
 *   PATCH  …/contacts/fields/{fieldId}  label, position, choices (business.settings)
 *   DELETE …/contacts/fields/{fieldId}  archive: values kept, hidden (business.settings)
 *
 * Tags are added to contacts through the contact PATCH (the whole list). The type of a field never
 * changes; choices keep their IDs, so a rename keeps every value; removing a choice that any contact
 * (deleted ones included, they can be restored) still uses is 409 `choice_in_use`.
 */
import {
  contactTagListSchema,
  contactTagSchema,
  createCustomFieldRequestSchema,
  CUSTOM_FIELD_LIMIT,
  customFieldListSchema,
  customFieldSchema,
  listContactTagsQuerySchema,
  renameTagRequestSchema,
  updateCustomFieldRequestSchema,
  type ContactTag as ContactTagResponse,
} from '@marketing-os/contracts';
import { ConflictError, getContext, NotFoundError, recordActivity } from '@marketing-os/core';
import { runSerializable, type ContactCustomField, type ContactTag } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import {
  ACTIVE,
  addEvent,
  choicesOf,
  invalid,
  isUuid,
  newChoices,
  tagKey,
  toCustomFieldResponse,
  type Choice,
  type ContactsDb,
} from '../services/contacts.js';

type TagParams = { tagId: string };
type FieldParams = { fieldId: string };

// ---- Tags --------------------------------------------------------------------------------------------

async function withCounts(db: ContactsDb, tags: ContactTag[]): Promise<ContactTagResponse[]> {
  if (tags.length === 0) return [];
  const links = await db.contactTagLink.findMany({
    where: { tagId: { in: tags.map((tag) => tag.id) }, contact: ACTIVE },
    select: { tagId: true },
  });
  const counts = new Map<string, number>();
  for (const link of links) counts.set(link.tagId, (counts.get(link.tagId) ?? 0) + 1);
  return tags.map((tag) => ({
    id: tag.id,
    name: tag.name,
    contactCount: counts.get(tag.id) ?? 0,
    createdAt: tag.createdAt.toISOString(),
  }));
}

async function findTag(db: ContactsDb, tagId: string): Promise<ContactTag> {
  if (!isUuid(tagId)) throw new NotFoundError();
  const tag = await db.contactTag.findFirst({ where: { id: tagId } });
  if (tag === null) throw new NotFoundError();
  return tag;
}

/** Alphabetical; the cursor is the last tag's lower-cased name (unique per business). */
export const listContactTagsHandler: RequestHandler = async (req, res) => {
  const query = parseInput(listContactTagsQuerySchema, req.query);
  const db = getContext().db;
  const prefix = query.q === undefined ? undefined : tagKey(query.q);
  const rows = await db.contactTag.findMany({
    where: {
      AND: [
        ...(query.cursor === undefined ? [] : [{ nameKey: { gt: query.cursor } }]),
        ...(prefix === undefined ? [] : [{ nameKey: { startsWith: prefix } }]),
      ],
    },
    orderBy: { nameKey: 'asc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  sendJson(res, contactTagListSchema, {
    data: await withCounts(db, page),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.nameKey ?? null) : null,
  });
};

export const renameContactTagHandler: RequestHandler<TagParams> = async (req, res) => {
  const body = parseInput(renameTagRequestSchema, req.body);
  const ctx = getContext();
  const tag = await runSerializable(ctx.db, async (tx) => {
    const current = await findTag(tx, req.params.tagId);
    const key = tagKey(body.name);
    if (current.name === body.name) return current;
    const taken = await tx.contactTag.findFirst({
      where: { nameKey: key, id: { not: current.id } },
    });
    if (taken !== null) {
      throw new ConflictError('A tag with this name already exists.', {
        details: { reason: 'tag_name_taken' },
      });
    }
    const renamed = await tx.contactTag.update({
      where: { id: current.id },
      data: { name: body.name, nameKey: key },
    });
    await recordActivity(
      'contact.tag_renamed',
      { type: 'contact_tag', id: renamed.id },
      null,
      { from: current.name, to: renamed.name },
      tx,
    );
    return renamed;
  });
  const [response] = await withCounts(ctx.db, [tag]);
  if (response === undefined) throw new Error('tag response missing');
  sendJson(res, contactTagSchema, response);
};

export const deleteContactTagHandler: RequestHandler<TagParams> = async (req, res) => {
  const ctx = getContext();
  await runSerializable(ctx.db, async (tx) => {
    const tag = await findTag(tx, req.params.tagId);
    const links = await tx.contactTagLink.findMany({
      where: { tagId: tag.id },
      select: { contactId: true },
    });
    // Every contact that had it gets `tag.removed` on its timeline (soft-deleted ones too).
    for (const link of links) await addEvent(tx, link.contactId, 'tag.removed', { tag: tag.name });
    await tx.contactTag.delete({ where: { id: tag.id } });
    await recordActivity(
      'contact.tag_deleted',
      { type: 'contact_tag', id: tag.id },
      null,
      { name: tag.name, contacts: links.length },
      tx,
    );
  });
  sendNoContent(res);
};

// ---- Custom fields -------------------------------------------------------------------------------------

async function findField(db: ContactsDb, fieldId: string): Promise<ContactCustomField> {
  if (!isUuid(fieldId)) throw new NotFoundError();
  const field = await db.contactCustomField.findFirst({ where: { id: fieldId, archivedAt: null } });
  if (field === null) throw new NotFoundError();
  return field;
}

const labelKey = (label: string) => label.trim().toLowerCase();

async function assertLabelFree(db: ContactsDb, label: string, exceptId?: string): Promise<void> {
  const taken = await db.contactCustomField.findFirst({
    where: {
      labelKey: labelKey(label),
      archivedAt: null,
      ...(exceptId === undefined ? {} : { id: { not: exceptId } }),
    },
    select: { id: true },
  });
  if (taken !== null) {
    throw new ConflictError('A field with this name already exists.', {
      details: { reason: 'custom_field_name_taken' },
    });
  }
}

export const listCustomFieldsHandler: RequestHandler = async (_req, res) => {
  const rows = await getContext().db.contactCustomField.findMany({
    where: { archivedAt: null },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
  });
  sendJson(res, customFieldListSchema, { data: rows.map(toCustomFieldResponse) });
};

export const createCustomFieldHandler: RequestHandler = async (req, res) => {
  const body = parseInput(createCustomFieldRequestSchema, req.body);
  const ctx = getContext();
  const field = await runSerializable(ctx.db, async (tx) => {
    const active = await tx.contactCustomField.findMany({
      where: { archivedAt: null },
      select: { position: true },
    });
    if (active.length >= CUSTOM_FIELD_LIMIT) {
      throw new ConflictError(`A business has at most ${String(CUSTOM_FIELD_LIMIT)} fields.`, {
        details: { reason: 'custom_field_limit_reached' },
      });
    }
    await assertLabelFree(tx, body.label);
    const created = await tx.contactCustomField.create({
      data: {
        businessId: ctx.requireBusinessId(),
        label: body.label,
        labelKey: labelKey(body.label),
        type: body.type,
        choices: body.type === 'single_choice' ? newChoices(body.choices ?? []) : [],
        position: active.reduce((max, row) => Math.max(max, row.position + 1), 0),
        createdByType: ctx.actorType,
        createdByUserId: ctx.userId ?? null,
      },
    });
    await recordActivity(
      'contact.field_created',
      { type: 'contact_custom_field', id: created.id },
      null,
      { label: created.label, type: created.type },
      tx,
    );
    return created;
  });
  sendJson(res, customFieldSchema, toCustomFieldResponse(field), 201);
};

export const updateCustomFieldHandler: RequestHandler<FieldParams> = async (req, res) => {
  const body = parseInput(updateCustomFieldRequestSchema, req.body);
  const ctx = getContext();
  const field = await runSerializable(ctx.db, async (tx) => {
    const current = await findField(tx, req.params.fieldId);
    const changes: string[] = [];
    let choices: Choice[] | undefined;
    if (body.label !== undefined && body.label !== current.label) {
      await assertLabelFree(tx, body.label, current.id);
      changes.push('label');
    }
    if (body.position !== undefined && body.position !== current.position) changes.push('position');
    if (body.choices !== undefined) {
      if (current.type !== 'single_choice') {
        throw invalid('choices', 'not_single_choice', 'Only single choice fields have choices');
      }
      const existing = choicesOf(current);
      const known = new Set(existing.map((choice) => choice.id));
      choices = body.choices.map((choice, index) => {
        if (choice.id === undefined)
          return { id: newChoices([choice.label])[0]?.id ?? '', label: choice.label };
        if (!known.has(choice.id)) {
          throw invalid(`choices.${String(index)}.id`, 'unknown_choice', 'There is no such choice');
        }
        return { id: choice.id, label: choice.label };
      });
      const kept = new Set(choices.map((choice) => choice.id));
      for (const removed of existing.filter((choice) => !kept.has(choice.id))) {
        const used = await tx.contact.count({
          where: {
            eraseRequestedAt: null,
            customFields: { path: [current.id], equals: removed.id },
          },
        });
        if (used > 0) {
          throw new ConflictError(`Contacts still use the choice "${removed.label}".`, {
            details: { reason: 'choice_in_use' },
          });
        }
      }
      if (JSON.stringify(choices) !== JSON.stringify(existing)) changes.push('choices');
    }
    if (changes.length === 0) return current;
    const updated = await tx.contactCustomField.update({
      where: { id: current.id },
      data: {
        ...(body.label === undefined ? {} : { label: body.label, labelKey: labelKey(body.label) }),
        ...(body.position === undefined ? {} : { position: body.position }),
        ...(choices === undefined ? {} : { choices }),
      },
    });
    await recordActivity(
      'contact.field_updated',
      { type: 'contact_custom_field', id: updated.id },
      null,
      { changes },
      tx,
    );
    return updated;
  });
  sendJson(res, customFieldSchema, toCustomFieldResponse(field));
};

export const archiveCustomFieldHandler: RequestHandler<FieldParams> = async (req, res) => {
  const ctx = getContext();
  await runSerializable(ctx.db, async (tx) => {
    const field = await findField(tx, req.params.fieldId);
    await tx.contactCustomField.update({
      where: { id: field.id },
      data: { archivedAt: new Date() },
    });
    await recordActivity(
      'contact.field_archived',
      { type: 'contact_custom_field', id: field.id },
      null,
      { label: field.label, type: field.type },
      tx,
    );
  });
  sendNoContent(res);
};
