/**
 * GET /businesses/{businessId}/activity (Week 1 plan day 6; contracts shared/activity.ts): the
 * business's activity log, newest first, with cursor pagination and filters. Any member.
 *
 * Names of actors are read through this business's memberships (also removed members), so the page
 * never reveals anything about a user outside the business.
 */
import {
  ACTIVITY_MODULE_PREFIXES,
  activityListSchema,
  listActivityQuerySchema,
  type ActivityEntry,
  type ActivityList,
  type ActivityModule,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { TenantClient } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';

/** Display names of these users, as members (current or former) of the current business. */
export async function memberNames(userIds: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Map();
  const rows = await getContext().db.membership.findMany({
    where: { userId: { in: unique } },
    select: { userId: true, user: { select: { name: true, email: true } } },
  });
  return new Map(rows.map((row) => [row.userId, row.user.name ?? row.user.email]));
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The entries of one part of the app, and what was asked for, approved or refused in it. */
function ofModule(module: ActivityModule) {
  const { actions, requests } = ACTIVITY_MODULE_PREFIXES[module];
  return {
    OR: [
      ...actions.map((prefix) => ({ action: { startsWith: prefix } })),
      ...requests.map((prefix) => ({
        AND: [
          { OR: [{ action: { startsWith: 'approval.' } }, { action: { startsWith: 'action.' } }] },
          { metadata: { path: ['actionType'], string_starts_with: prefix } },
        ],
      })),
    ],
  };
}

export const listActivityHandler: RequestHandler = async (req, res) => {
  const query = parseInput(listActivityQuerySchema, req.query);
  const page = await readActivity(
    {
      ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
      ...(query.module === undefined ? {} : ofModule(query.module)),
      ...(query.actorType === undefined ? {} : { actorType: query.actorType }),
      ...(query.action === undefined ? {} : { action: query.action }),
      ...(query.entityType === undefined ? {} : { entityType: query.entityType }),
      ...(query.entityId === undefined ? {} : { entityId: query.entityId }),
      ...(query.from === undefined && query.to === undefined
        ? {}
        : {
            createdAt: {
              ...(query.from === undefined ? {} : { gte: new Date(query.from) }),
              ...(query.to === undefined ? {} : { lt: new Date(query.to) }),
            },
          }),
    },
    query.limit,
  );
  sendJson(res, activityListSchema, page);
};

type ActivityWhere = NonNullable<Parameters<TenantClient['activityLog']['findMany']>[0]>['where'];

/** The newest entries first; also the main dashboard's "latest activity". */
export async function readActivity(
  where: ActivityWhere & object,
  limit: number,
): Promise<ActivityList> {
  const rows = await getContext().db.activityLog.findMany({
    where,
    orderBy: { id: 'desc' },
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  const names = await memberNames(
    page.flatMap((row) => (row.actorUserId === null ? [] : [row.actorUserId])),
  );
  const data: ActivityEntry[] = page.map((row) => ({
    id: row.id,
    actor: {
      type: row.actorType,
      userId: row.actorUserId,
      name: row.actorUserId === null ? null : (names.get(row.actorUserId) ?? null),
    },
    action: row.action,
    entity:
      row.entityType === null || row.entityId === null
        ? null
        : { type: row.entityType, id: row.entityId },
    reason: row.reason,
    metadata: isJsonObject(row.metadata) ? (row.metadata as ActivityEntry['metadata']) : {},
    requestId: row.requestId,
    createdAt: row.createdAt.toISOString(),
  }));
  return { data, nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}
