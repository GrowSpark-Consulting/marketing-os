/**
 * Segments (Week 5; D35; contracts shared/segments.ts): saved filters on contacts.
 *   GET    …/contacts/segments                       by name
 *   POST   …/contacts/segments                       create (drafts.write), Idempotency-Key
 *   POST   …/contacts/segments/preview               count and first contacts of rules that are not saved
 *   POST   …/contacts/segments/suggest               AI turns a sentence into rules, saves nothing (drafts.write)
 *   GET    …/contacts/segments/{segmentId}
 *   PATCH  …/contacts/segments/{segmentId}           (drafts.write)
 *   DELETE …/contacts/segments/{segmentId}           (drafts.write)
 *   GET    …/contacts/segments/{segmentId}/count     ?channel: also how many can be messaged on it
 *   GET    …/contacts/segments/{segmentId}/contacts  newest first
 *
 * The rules, their compiler and the counting live in packages/gateway (segments/).
 */
import {
  contactListSchema,
  createSegmentRequestSchema,
  listSegmentContactsQuerySchema,
  listSegmentsQuerySchema,
  previewSegmentRequestSchema,
  segmentCountQuerySchema,
  segmentCountSchema,
  segmentListSchema,
  segmentPresetKeySchema,
  segmentPreviewSchema,
  segmentSchema,
  segmentSuggestionSchema,
  suggestSegmentRequestSchema,
  updateSegmentRequestSchema,
  type Segment,
} from '@marketing-os/contracts';
import type { Ai } from '@marketing-os/ai';
import { getContext } from '@marketing-os/core';
import { createSegments, createSegmentSuggest, type SegmentRow } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import { actorView, toListItems } from '../services/contacts.js';
import { memberNames } from './activity.js';

type SegmentParams = { segmentId: string };

function toSegment({ row, rules, issues }: SegmentRow, names: Map<string, string>): Segment {
  return {
    id: row.id,
    name: row.name,
    rules,
    presetKey: segmentPresetKeySchema.nullable().catch(null).parse(row.presetKey),
    issues,
    createdBy: actorView(row.createdByType, row.createdByUserId, names),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
const namesFor = (rows: readonly SegmentRow[]) =>
  memberNames(rows.map(({ row }) => row.createdByUserId).filter((id) => id !== null));

export interface SegmentHandlers {
  list: RequestHandler;
  create: RequestHandler;
  preview: RequestHandler;
  suggest: RequestHandler;
  get: RequestHandler<SegmentParams>;
  update: RequestHandler<SegmentParams>;
  remove: RequestHandler<SegmentParams>;
  count: RequestHandler<SegmentParams>;
  contacts: RequestHandler<SegmentParams>;
}

export function createSegmentHandlers(options: {
  now: () => Date;
  ai: Pick<Ai, 'generateJson'>;
}): SegmentHandlers {
  const segments = createSegments(options);
  const suggestSegment = createSegmentSuggest(options);
  const one = async (row: SegmentRow) => toSegment(row, await namesFor([row]));

  const list: RequestHandler = async (req, res) => {
    const query = parseInput(listSegmentsQuerySchema, req.query);
    const { data, nextCursor } = await segments.list(query);
    const names = await namesFor(data);
    sendJson(res, segmentListSchema, {
      data: data.map((row) => toSegment(row, names)),
      nextCursor,
    });
  };
  const create: RequestHandler = async (req, res) => {
    const body = parseInput(createSegmentRequestSchema, req.body);
    sendJson(res, segmentSchema, await one(await segments.create(body)), 201);
  };
  const preview: RequestHandler = async (req, res) => {
    const { rules, channel } = parseInput(previewSegmentRequestSchema, req.body);
    const { contacts, ...counted } = await segments.preview(rules, channel);
    sendJson(res, segmentPreviewSchema, {
      ...counted,
      contacts: await toListItems(getContext().db, contacts),
    });
  };
  const suggest: RequestHandler = async (req, res) => {
    const input = parseInput(suggestSegmentRequestSchema, req.body);
    sendJson(res, segmentSuggestionSchema, await suggestSegment(input));
  };
  const get: RequestHandler<SegmentParams> = async (req, res) => {
    sendJson(res, segmentSchema, await one(await segments.get(req.params.segmentId)));
  };
  const update: RequestHandler<SegmentParams> = async (req, res) => {
    const body = parseInput(updateSegmentRequestSchema, req.body);
    sendJson(res, segmentSchema, await one(await segments.update(req.params.segmentId, body)));
  };
  const remove: RequestHandler<SegmentParams> = async (req, res) => {
    await segments.remove(req.params.segmentId);
    sendNoContent(res);
  };
  const count: RequestHandler<SegmentParams> = async (req, res) => {
    const { channel } = parseInput(segmentCountQuerySchema, req.query);
    sendJson(res, segmentCountSchema, await segments.count(req.params.segmentId, channel));
  };
  const contacts: RequestHandler<SegmentParams> = async (req, res) => {
    const query = parseInput(listSegmentContactsQuerySchema, req.query);
    const { data, nextCursor } = await segments.contacts(req.params.segmentId, query);
    sendJson(res, contactListSchema, {
      data: await toListItems(getContext().db, data),
      nextCursor,
    });
  };
  return { list, create, preview, suggest, get, update, remove, count, contacts };
}
