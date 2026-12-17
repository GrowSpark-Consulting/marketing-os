/**
 * Mock handlers for Notifications (packages/contracts/src/shared/notifications.ts).
 */
import {
  listNotificationsQuerySchema,
  notificationListSchema,
  unreadCountSchema,
  type Notification,
} from '@marketing-os/contracts';
import { http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, requireBusiness } from './accounts';
import { getMockDb, saveMockDb, uuidv7, type MockDb } from './db';
import { handle, noContent, notFound, ok, parseInput } from './respond';

const API = `${API_BASE_URL}/api/v1`;
const HOUR_MS = 60 * 60 * 1000;

type MockNotificationRecord = Notification & { businessId: string; userId: string };
type MockDbWithNotifications = MockDb & { notifications?: MockNotificationRecord[] };

function seedNotifications(db: MockDb): MockNotificationRecord[] {
  const dental = db.businesses.find((b) => b.name === 'Sunrise Dental');
  const now = Date.now();
  const records: MockNotificationRecord[] = [];
  if (dental) {
    records.push(
      {
        id: uuidv7(now - HOUR_MS),
        businessId: dental.id,
        userId: db.currentUserId,
        type: 'approval.requested',
        title: 'Approval requested: Publish website update',
        body: 'Review and decide this pending website publish in the Approvals inbox.',
        link: `/b/${dental.id}/approvals`,
        entity: { type: 'approval', id: uuidv7(now - 2 * HOUR_MS) },
        readAt: null,
        createdAt: new Date(now - HOUR_MS).toISOString(),
      },
      {
        id: uuidv7(now - 6 * HOUR_MS),
        businessId: dental.id,
        userId: db.currentUserId,
        type: 'ai.allowance_warning',
        title: 'Monthly AI usage reached 80%',
        body: 'You have used 82% of your monthly AI allowance.',
        link: `/b/${dental.id}`,
        entity: null,
        readAt: new Date(now - 4 * HOUR_MS).toISOString(),
        createdAt: new Date(now - 6 * HOUR_MS).toISOString(),
      },
    );
  }
  return records;
}

export function getMockNotifications(db: MockDb = getMockDb()): MockNotificationRecord[] {
  const withNotifs = db as MockDbWithNotifications;
  withNotifs.notifications ??= seedNotifications(db);
  return withNotifs.notifications;
}

function toNotification(record: MockNotificationRecord): Notification {
  const { businessId: _b, userId: _u, ...notification } = record;
  return notification;
}

export const notificationHandlers = [
  http.get(`${API}/businesses/:businessId/notifications`, ({ request, params }) =>
    handle(() => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business } = requireBusiness(db, auth, String(params.businessId));
      const url = new URL(request.url);
      const query = parseInput(listNotificationsQuerySchema, {
        ...(url.searchParams.get('cursor') ? { cursor: url.searchParams.get('cursor') } : {}),
        ...(url.searchParams.get('limit') ? { limit: url.searchParams.get('limit') } : {}),
        ...(url.searchParams.get('unread') ? { unread: url.searchParams.get('unread') } : {}),
      });

      const all = getMockNotifications(db)
        .filter((n) => n.businessId === business.id && n.userId === auth.userId)
        .filter((n) => (query.unread ? n.readAt === null : true))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

      const startIndex = query.cursor
        ? Math.max(0, all.findIndex((n) => n.id === query.cursor) + 1)
        : 0;
      const slice = all.slice(startIndex, startIndex + query.limit);
      const last = slice.at(-1);
      const nextCursor = startIndex + slice.length < all.length && last ? last.id : null;

      return Promise.resolve(
        ok(notificationListSchema, { data: slice.map(toNotification), nextCursor }),
      );
    }),
  ),

  http.get(`${API}/businesses/:businessId/notifications/unread-count`, ({ request, params }) =>
    handle(() => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business } = requireBusiness(db, auth, String(params.businessId));
      const count = getMockNotifications(db).filter(
        (n) => n.businessId === business.id && n.userId === auth.userId && n.readAt === null,
      ).length;
      return Promise.resolve(ok(unreadCountSchema, { count }));
    }),
  ),

  http.post(
    `${API}/businesses/:businessId/notifications/:notificationId/read`,
    ({ request, params }) =>
      handle(() => {
        const db = getMockDb();
        const auth = authenticate(request, db);
        const { business } = requireBusiness(db, auth, String(params.businessId));
        const record = getMockNotifications(db).find(
          (n) =>
            n.businessId === business.id &&
            n.userId === auth.userId &&
            n.id === String(params.notificationId),
        );
        if (!record) throw notFound('Notification not found.');
        if (record.readAt === null) {
          record.readAt = new Date().toISOString();
          saveMockDb();
        }
        return Promise.resolve(noContent());
      }),
  ),

  http.post(`${API}/businesses/:businessId/notifications/read-all`, ({ request, params }) =>
    handle(() => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business } = requireBusiness(db, auth, String(params.businessId));
      const nowIso = new Date().toISOString();
      let changed = false;
      for (const n of getMockNotifications(db)) {
        if (n.businessId === business.id && n.userId === auth.userId && n.readAt === null) {
          n.readAt = nowIso;
          changed = true;
        }
      }
      if (changed) saveMockDb();
      return Promise.resolve(noContent());
    }),
  ),
];
