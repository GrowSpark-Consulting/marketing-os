/**
 * Duplicate review (Week 2 plan day 11; contracts shared/contacts.ts; D19). Nothing is ever merged:
 *   GET  …/contacts/duplicates                       ?status=open|dismissed, newest first (any member)
 *   GET  …/contacts/duplicates/count                 open flags (any member)
 *   POST …/contacts/duplicates/{duplicateId}/dismiss "not a duplicate" (drafts.write)
 *
 * A flag whose contacts are not both active (deleted, erase requested) is hidden: 404, not listed,
 * not counted. Dismissing a dismissed flag returns it unchanged (200).
 */
import {
  duplicateCountSchema,
  duplicateListSchema,
  duplicateSchema,
  listDuplicatesQuerySchema,
  type Duplicate,
} from '@marketing-os/contracts';
import { getContext, NotFoundError, recordActivity } from '@marketing-os/core';
import { runSerializable, type Contact, type ContactDuplicate } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import {
  ACTIVE,
  actorView,
  addEvent,
  isUuid,
  matchedOn,
  toListItems,
  type ContactsDb,
} from '../services/contacts.js';
import { memberNames } from './activity.js';
import type { RouteDependencies } from './deps.js';

type DuplicateParams = { duplicateId: string };
type FlagRow = ContactDuplicate & { contactA: Contact; contactB: Contact };

const visible = { contactA: ACTIVE, contactB: ACTIVE } as const;

async function toResponses(db: ContactsDb, rows: FlagRow[]): Promise<Duplicate[]> {
  const contacts = await toListItems(
    db,
    rows.flatMap((row) => [row.contactA, row.contactB]),
  );
  const byId = new Map(contacts.map((item) => [item.id, item]));
  const names = await memberNames(
    rows.flatMap((row) => (row.dismissedByUserId === null ? [] : [row.dismissedByUserId])),
  );
  return rows.map((row) => {
    const a = byId.get(row.contactAId);
    const b = byId.get(row.contactBId);
    if (a === undefined || b === undefined) throw new Error('duplicate contact missing');
    return {
      id: row.id,
      contacts: [a, b],
      matchedOn: matchedOn(row),
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      dismissedAt: row.dismissedAt?.toISOString() ?? null,
      dismissedBy:
        row.dismissedByType === null
          ? null
          : actorView(row.dismissedByType, row.dismissedByUserId, names),
    };
  });
}

export const listDuplicatesHandler: RequestHandler = async (req, res) => {
  const query = parseInput(listDuplicatesQuerySchema, req.query);
  const db = getContext().db;
  const rows = await db.contactDuplicate.findMany({
    where: {
      ...visible,
      status: query.status,
      ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
    },
    include: { contactA: true, contactB: true },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  sendJson(res, duplicateListSchema, {
    data: await toResponses(db, page),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  });
};

export const countDuplicatesHandler: RequestHandler = async (_req, res) => {
  const open = await getContext().db.contactDuplicate.count({
    where: { ...visible, status: 'open' },
  });
  sendJson(res, duplicateCountSchema, { open });
};

export function dismissDuplicateHandler(deps: RouteDependencies): RequestHandler<DuplicateParams> {
  return async (req, res) => {
    const ctx = getContext();
    if (!isUuid(req.params.duplicateId)) throw new NotFoundError();
    const row = await runSerializable(ctx.db, async (tx) => {
      const flag = await tx.contactDuplicate.findFirst({
        where: { id: req.params.duplicateId, ...visible },
        include: { contactA: true, contactB: true },
      });
      if (flag === null) throw new NotFoundError();
      if (flag.status === 'dismissed') return flag;
      const dismissed = await tx.contactDuplicate.update({
        where: { id: flag.id },
        data: {
          status: 'dismissed',
          dismissedAt: deps.now(),
          dismissedByType: ctx.actorType,
          dismissedByUserId: ctx.userId ?? null,
        },
        include: { contactA: true, contactB: true },
      });
      const on = matchedOn(dismissed);
      await addEvent(tx, dismissed.contactAId, 'duplicate.dismissed', {
        duplicateId: dismissed.id,
        otherContactId: dismissed.contactBId,
        matchedOn: on,
      });
      await addEvent(tx, dismissed.contactBId, 'duplicate.dismissed', {
        duplicateId: dismissed.id,
        otherContactId: dismissed.contactAId,
        matchedOn: on,
      });
      await recordActivity(
        'contact.duplicate_dismissed',
        { type: 'contact_duplicate', id: dismissed.id },
        null,
        { contactIds: [dismissed.contactAId, dismissed.contactBId], matchedOn: on },
        tx,
      );
      return dismissed;
    });
    const [response] = await toResponses(ctx.db, [row]);
    if (response === undefined) throw new Error('duplicate response missing');
    sendJson(res, duplicateSchema, response);
  };
}
