/**
 * Mock handlers for the Approvals inbox (packages/contracts/src/shared/approvals.ts).
 */
import {
  approvalListSchema,
  approvalSchema,
  approveRequestSchema,
  listApprovalsQuerySchema,
  rejectRequestSchema,
  type Approval,
} from '@marketing-os/contracts';
import { http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import { getMockDb, saveMockDb, uuidv7, type MockDb } from './db';
import { MockApiError, forbidden, handle, notFound, ok, parseInput, readBody } from './respond';

const API = `${API_BASE_URL}/api/v1`;
const HOUR_MS = 60 * 60 * 1000;

type MockDbWithApprovals = MockDb & { approvals?: MockApprovalRecord[] };

type MockApprovalRecord = Approval & { businessId: string };

function seedApprovals(db: MockDb): MockApprovalRecord[] {
  const dental = db.businesses.find((b) => b.name === 'Sunrise Dental');
  const cafe = db.businesses.find((b) => b.name === 'Green Leaf Café');
  const now = Date.now();
  const you = db.users.find((u) => u.id === db.currentUserId);
  const editor = db.users.find((u) => u.email.includes('editor'));

  const records: MockApprovalRecord[] = [];
  if (dental) {
    records.push(
      {
        id: uuidv7(now - 2 * HOUR_MS),
        businessId: dental.id,
        actionType: 'content.website.publish',
        status: 'pending',
        title: 'Publish website update',
        summary: 'Update home page hero and services list.',
        details: [
          { label: 'Site', value: 'Sunrise Dental' },
          { label: 'Pages', value: 'Home, Services' },
        ],
        requestedBy: {
          type: 'ai',
          userId: editor?.id ?? db.currentUserId,
          name: editor?.name ?? 'Editor',
        },
        reason: 'AI prepared a website refresh from your latest services.',
        createdAt: new Date(now - 2 * HOUR_MS).toISOString(),
        expiresAt: new Date(now + 70 * HOUR_MS).toISOString(),
        decidedBy: null,
        decidedAt: null,
        decisionNote: null,
        jobId: null,
      },
      {
        id: uuidv7(now - 5 * HOUR_MS),
        businessId: dental.id,
        actionType: 'test.broadcast',
        status: 'pending',
        title: 'Send WhatsApp checkup reminder',
        summary: 'Send holiday checkup reminder to 140 opted-in patients.',
        details: [
          { label: 'Channel', value: 'WhatsApp' },
          { label: 'Recipients', value: '140' },
        ],
        requestedBy: {
          type: 'user',
          userId: db.currentUserId,
          name: you?.name ?? 'You',
        },
        reason: null,
        createdAt: new Date(now - 5 * HOUR_MS).toISOString(),
        expiresAt: new Date(now + 67 * HOUR_MS).toISOString(),
        decidedBy: null,
        decidedAt: null,
        decisionNote: null,
        jobId: null,
      },
      {
        id: uuidv7(now - 24 * HOUR_MS),
        businessId: dental.id,
        actionType: 'content.blog.publish',
        status: 'approved',
        title: 'Publish dental hygiene blog post',
        summary: '5 tips for daily dental hygiene.',
        details: [{ label: 'Slug', value: '/blog/daily-dental-hygiene' }],
        requestedBy: {
          type: 'user',
          userId: editor?.id ?? db.currentUserId,
          name: editor?.name ?? 'Editor',
        },
        reason: null,
        createdAt: new Date(now - 24 * HOUR_MS).toISOString(),
        expiresAt: new Date(now + 48 * HOUR_MS).toISOString(),
        decidedBy: { userId: db.currentUserId, name: you?.name ?? 'You' },
        decidedAt: new Date(now - 20 * HOUR_MS).toISOString(),
        decisionNote: 'Looks good.',
        jobId: uuidv7(now - 20 * HOUR_MS),
      },
    );
  }
  if (cafe) {
    records.push({
      id: uuidv7(now - 3 * HOUR_MS),
      businessId: cafe.id,
      actionType: 'content.website.publish',
      status: 'pending',
      title: 'Publish seasonal menu page',
      summary: 'Add winter specials to the menu page.',
      details: [{ label: 'Page', value: '/menu' }],
      requestedBy: { type: 'user', userId: db.currentUserId, name: you?.name ?? 'You' },
      reason: null,
      createdAt: new Date(now - 3 * HOUR_MS).toISOString(),
      expiresAt: new Date(now + 69 * HOUR_MS).toISOString(),
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      jobId: null,
    });
  }
  return records;
}

export function getMockApprovals(db: MockDb = getMockDb()): MockApprovalRecord[] {
  const withApprovals = db as MockDbWithApprovals;
  withApprovals.approvals ??= seedApprovals(db);
  return withApprovals.approvals;
}

function toApproval(record: MockApprovalRecord): Approval {
  const { businessId: _businessId, ...approval } = record;
  return approval;
}

function findApproval(db: MockDb, businessId: string, approvalId: string): MockApprovalRecord {
  const found = getMockApprovals(db).find(
    (a) => a.businessId === businessId && a.id === approvalId,
  );
  if (!found) throw notFound('Approval not found.');
  return found;
}

function assertPending(record: MockApprovalRecord): void {
  if (record.status === 'pending' && Date.parse(record.expiresAt) <= Date.now()) {
    record.status = 'expired';
    saveMockDb();
    throw new MockApiError(409, 'CONFLICT', 'This approval has expired.', {
      reason: 'approval_expired',
      status: 'expired',
    });
  }
  if (record.status !== 'pending') {
    throw new MockApiError(409, 'CONFLICT', 'This approval is no longer pending.', {
      reason: 'approval_not_pending',
      status: record.status,
    });
  }
}

export const approvalHandlers = [
  http.get(`${API}/businesses/:businessId/approvals`, ({ request, params }) =>
    handle(() => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business } = requireBusiness(db, auth, String(params.businessId));
      const url = new URL(request.url);
      const query = parseInput(listApprovalsQuerySchema, {
        ...(url.searchParams.get('cursor') ? { cursor: url.searchParams.get('cursor') } : {}),
        ...(url.searchParams.get('limit') ? { limit: url.searchParams.get('limit') } : {}),
        ...(url.searchParams.get('status') ? { status: url.searchParams.get('status') } : {}),
      });

      const all = getMockApprovals(db)
        .filter((a) => a.businessId === business.id)
        .filter((a) => (query.status ? a.status === query.status : true))
        .sort((a, b) => {
          if (!query.status) {
            if (a.status === 'pending' && b.status !== 'pending') return -1;
            if (a.status !== 'pending' && b.status === 'pending') return 1;
          }
          return Date.parse(b.createdAt) - Date.parse(a.createdAt);
        });

      const startIndex = query.cursor
        ? Math.max(0, all.findIndex((a) => a.id === query.cursor) + 1)
        : 0;
      const slice = all.slice(startIndex, startIndex + query.limit);
      const last = slice.at(-1);
      const nextCursor = startIndex + slice.length < all.length && last ? last.id : null;

      return Promise.resolve(ok(approvalListSchema, { data: slice.map(toApproval), nextCursor }));
    }),
  ),

  http.get(`${API}/businesses/:businessId/approvals/:approvalId`, ({ request, params }) =>
    handle(() => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business } = requireBusiness(db, auth, String(params.businessId));
      const record = findApproval(db, business.id, String(params.approvalId));
      return Promise.resolve(ok(approvalSchema, toApproval(record)));
    }),
  ),

  http.post(`${API}/businesses/:businessId/approvals/:approvalId/approve`, ({ request, params }) =>
    handle(async () => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, String(params.businessId));
      requirePermission(role, 'approvals.decide');
      const body = parseInput(approveRequestSchema, (await readBody(request)) ?? {});

      return idempotent(request, auth, db, () => {
        const record = findApproval(db, business.id, String(params.approvalId));
        assertPending(record);
        const user = db.users.find((u) => u.id === auth.userId);
        record.status = 'approved';
        record.decidedBy = { userId: auth.userId, name: user?.name ?? user?.email ?? null };
        record.decidedAt = new Date().toISOString();
        record.decisionNote = body.note ?? null;
        record.jobId = uuidv7();
        saveMockDb();
        return ok(approvalSchema, toApproval(record));
      });
    }),
  ),

  http.post(`${API}/businesses/:businessId/approvals/:approvalId/reject`, ({ request, params }) =>
    handle(async () => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, String(params.businessId));
      requirePermission(role, 'approvals.decide');
      const body = parseInput(rejectRequestSchema, await readBody(request));

      return idempotent(request, auth, db, () => {
        const record = findApproval(db, business.id, String(params.approvalId));
        assertPending(record);
        const user = db.users.find((u) => u.id === auth.userId);
        record.status = 'rejected';
        record.decidedBy = { userId: auth.userId, name: user?.name ?? user?.email ?? null };
        record.decidedAt = new Date().toISOString();
        record.decisionNote = body.note;
        saveMockDb();
        return ok(approvalSchema, toApproval(record));
      });
    }),
  ),

  http.post(`${API}/businesses/:businessId/approvals/:approvalId/cancel`, ({ request, params }) =>
    handle(() => {
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, String(params.businessId));
      const record = findApproval(db, business.id, String(params.approvalId));
      const isRequester = record.requestedBy.userId === auth.userId;
      const canDecide = role === 'owner' || role === 'admin';
      if (!isRequester && !canDecide) {
        throw forbidden(
          'Only the requester, an Owner, or an Admin may cancel this approval.',
          'role_not_allowed',
        );
      }

      return idempotent(request, auth, db, () => {
        assertPending(record);
        const user = db.users.find((u) => u.id === auth.userId);
        record.status = 'cancelled';
        record.decidedBy = { userId: auth.userId, name: user?.name ?? user?.email ?? null };
        record.decidedAt = new Date().toISOString();
        saveMockDb();
        return ok(approvalSchema, toApproval(record));
      });
    }),
  ),
];
