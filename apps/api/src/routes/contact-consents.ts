/**
 * Contact consent (Week 2 plan day 11; contracts shared/contacts.ts; D19; V1 plan 9.1):
 *   GET  …/contacts/{contactId}/consents  history, newest first, paginated, optional channel (any member)
 *   POST …/contacts/{contactId}/consents  record consent or a withdrawal by hand (drafts.write)
 *
 * A record is proof and never changes (a trigger refuses UPDATE): a withdrawal is a new record. A
 * record made by hand has source `manual`, the wording the member typed (required) and no IP
 * address (the IP is proof only when the person submits a form themselves). The latest record per
 * channel (recorded last) decides whether the contact may be messaged (gateway consent.ts).
 * Recording writes a timeline event { channel, status, source } and an activity entry with the same
 * facts and no personal data.
 */
import {
  consentHistorySchema,
  consentRecordSchema,
  listConsentsQuerySchema,
  recordConsentRequestSchema,
} from '@marketing-os/contracts';
import { getContext, recordActivity } from '@marketing-os/core';
import { runSerializable } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import { actorNow, addEvent, toConsentRecord } from '../services/contacts.js';
import { memberNames } from './activity.js';
import { findActiveContact } from './contacts.js';

type ContactParams = { contactId: string };

export const listConsentsHandler: RequestHandler<ContactParams> = async (req, res) => {
  const query = parseInput(listConsentsQuerySchema, req.query);
  const db = getContext().db;
  const contact = await findActiveContact(db, req.params.contactId);
  const rows = await db.contactConsent.findMany({
    where: {
      contactId: contact.id,
      ...(query.channel === undefined ? {} : { channel: query.channel }),
      ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
    },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const names = await memberNames(
    page.flatMap((row) => (row.recordedByUserId === null ? [] : [row.recordedByUserId])),
  );
  sendJson(res, consentHistorySchema, {
    data: page.map((row) => toConsentRecord(row, names)),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  });
};

export function recordConsentHandler(): RequestHandler<ContactParams> {
  return async (req, res) => {
    const body = parseInput(recordConsentRequestSchema, req.body);
    const ctx = getContext();
    const actor = actorNow();
    const record = await runSerializable(ctx.db, async (tx) => {
      const contact = await findActiveContact(tx, req.params.contactId);
      const created = await tx.contactConsent.create({
        data: {
          businessId: ctx.requireBusinessId(),
          contactId: contact.id,
          channel: body.channel,
          status: body.status,
          source: 'manual',
          wording: body.wording,
          ipAddress: null,
          recordedByType: actor.type,
          recordedByUserId: actor.userId,
        },
      });
      const facts = { channel: body.channel, status: body.status, source: 'manual' };
      await addEvent(tx, contact.id, 'consent.recorded', facts);
      await recordActivity(
        'contact.consent_recorded',
        { type: 'contact', id: contact.id },
        null,
        facts,
        tx,
      );
      return created;
    });
    const names = await memberNames(
      record.recordedByUserId === null ? [] : [record.recordedByUserId],
    );
    sendJson(res, consentRecordSchema, toConsentRecord(record, names), 201);
  };
}
