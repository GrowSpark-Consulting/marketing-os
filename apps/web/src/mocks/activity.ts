/**
 * Mock handlers for Activity Log (packages/contracts/src/shared/activity.ts).
 */
import {
  activityListSchema,
  listActivityQuerySchema,
  type ActivityEntry,
} from '@marketing-os/contracts';
import { http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, requireBusiness } from './accounts';
import { getMockDb, uuidv7, type MockDb } from './db';
import { handle, ok, parseInput } from './respond';

const API = `${API_BASE_URL}/api/v1`;
const HOUR_MS = 60 * 60 * 1000;

type MockActivityRecord = ActivityEntry & { businessId: string };
type MockDbWithActivity = MockDb & { activity?: MockActivityRecord[] };

function seedActivity(db: MockDb): MockActivityRecord[] {
  const dental = db.businesses.find((b) => b.name === 'Sunrise Dental');
  const now = Date.now();
  const you = db.users.find((u) => u.id === db.currentUserId);
  const editor = db.users.find((u) => u.email.includes('editor'));
  const records: MockActivityRecord[] = [];
  if (dental) {
    records.push(
      {
        id: uuidv7(now - 2 * HOUR_MS),
        businessId: dental.id,
        actor: {
          type: 'ai',
          userId: editor?.id ?? db.currentUserId,
          name: editor?.name ?? 'Editor',
        },
        action: 'approval.requested',
        entity: { type: 'approval', id: uuidv7(now - 2 * HOUR_MS) },
        reason: 'AI prepared a website refresh from your latest services.',
        metadata: { actionType: 'content.website.publish' },
        requestId: 'req-mock-act-1',
        createdAt: new Date(now - 2 * HOUR_MS).toISOString(),
      },
      {
        id: uuidv7(now - 24 * HOUR_MS),
        businessId: dental.id,
        actor: {
          type: 'user',
          userId: db.currentUserId,
          name: you?.name ?? 'You',
        },
        action: 'member.invited',
        entity: { type: 'invitation', id: uuidv7(now - 24 * HOUR_MS) },
        reason: null,
        metadata: { email: 'new@sunrisedental.in', role: 'editor' },
        requestId: 'req-mock-act-2',
        createdAt: new Date(now - 24 * HOUR_MS).toISOString(),
      },
    );
  }
  return records;
}

export function getMockActivity(db: MockDb = getMockDb()): MockActivityRecord[] {
  const withActivity = db as MockDbWithActivity;
  withActivity.activity ??= seedActivity(db);
  return withActivity.activity;
}

function toActivity(record: MockActivityRecord): ActivityEntry {
  const { businessId: _b, ...entry } = record;
  return entry;
}

export const activityHandlers = [
  http.get(`${API}/businesses/:businessId/activity`, ({ request, params }) =>
    handle(() => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business } = requireBusiness(db, auth, String(params.businessId));
      const url = new URL(request.url);
      const query = parseInput(listActivityQuerySchema, {
        ...(url.searchParams.get('cursor') ? { cursor: url.searchParams.get('cursor') } : {}),
        ...(url.searchParams.get('limit') ? { limit: url.searchParams.get('limit') } : {}),
        ...(url.searchParams.get('actorType')
          ? { actorType: url.searchParams.get('actorType') }
          : {}),
        ...(url.searchParams.get('action') ? { action: url.searchParams.get('action') } : {}),
        ...(url.searchParams.get('entityType')
          ? { entityType: url.searchParams.get('entityType') }
          : {}),
        ...(url.searchParams.get('entityId') ? { entityId: url.searchParams.get('entityId') } : {}),
        ...(url.searchParams.get('from') ? { from: url.searchParams.get('from') } : {}),
        ...(url.searchParams.get('to') ? { to: url.searchParams.get('to') } : {}),
      });

      const fromMs = query.from ? Date.parse(query.from) : undefined;
      const toMs = query.to ? Date.parse(query.to) : undefined;

      const all = getMockActivity(db)
        .filter((e) => e.businessId === business.id)
        .filter((e) => (query.actorType ? e.actor.type === query.actorType : true))
        .filter((e) => (query.action ? e.action === query.action : true))
        .filter((e) => (query.entityType ? e.entity?.type === query.entityType : true))
        .filter((e) => (query.entityId ? e.entity?.id === query.entityId : true))
        .filter((e) => {
          const at = Date.parse(e.createdAt);
          if (fromMs !== undefined && at < fromMs) return false;
          if (toMs !== undefined && at >= toMs) return false;
          return true;
        })
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

      const startIndex = query.cursor
        ? Math.max(0, all.findIndex((e) => e.id === query.cursor) + 1)
        : 0;
      const slice = all.slice(startIndex, startIndex + query.limit);
      const last = slice.at(-1);
      const nextCursor = startIndex + slice.length < all.length && last ? last.id : null;

      return Promise.resolve(ok(activityListSchema, { data: slice.map(toActivity), nextCursor }));
    }),
  ),
];
