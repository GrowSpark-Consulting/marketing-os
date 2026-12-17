import { IDEMPOTENT_REPLAYED_HEADER } from '@marketing-os/contracts';
import { setupServer } from 'msw/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEndpoints } from '@/lib/api/endpoints';
import { ApiRequestError, approvalConflict } from '@/lib/api/errors';
import { accountHandlers } from './accounts';
import { activityHandlers } from './activity';
import { approvalHandlers, getMockApprovals } from './approvals';
import { resetMockDb, type MockDb } from './db';
import { getMockNotifications, notificationHandlers } from './notifications';

const server = setupServer(
  ...accountHandlers,
  ...approvalHandlers,
  ...notificationHandlers,
  ...activityHandlers,
);

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

let db: MockDb;
beforeEach(() => {
  db = resetMockDb();
});

const api = createEndpoints(() => Promise.resolve('mock-token'));

function businessNamed(name: string): string {
  const business = db.businesses.find((b) => b.name === name);
  if (!business) throw new Error(`No seeded business ${name}`);
  return business.id;
}

async function failure(promise: Promise<unknown>): Promise<ApiRequestError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ApiRequestError)) throw new Error('Expected the request to fail');
  return error;
}

describe('Day 6 mock APIs (approvals, notifications, activity)', () => {
  it('lists approvals pending-first, supports cursor pagination and status filtering', async () => {
    const dental = businessNamed('Sunrise Dental');
    const page1 = await api.listApprovals(dental, { limit: '2' });
    expect(page1.data).toHaveLength(2);
    expect(page1.data.every((item) => item.status === 'pending')).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await api.listApprovals(dental, {
      limit: '2',
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0]?.status).toBe('approved');

    const onlyApproved = await api.listApprovals(dental, { status: 'approved' });
    expect(onlyApproved.data).toHaveLength(1);
    expect(onlyApproved.data[0]?.status).toBe('approved');
  });

  it('enforces approval role permissions, Idempotency-Key replay, and 409 conflicts', async () => {
    const dental = businessNamed('Sunrise Dental');
    const list = await api.listApprovals(dental, { status: 'pending' });
    const first = list.data[0];
    if (!first) throw new Error('Missing pending approval');

    const key = crypto.randomUUID();
    const approved = await api.approveApproval(dental, first.id, { note: 'Ship it' }, key);
    expect(approved.status).toBe('approved');
    expect(approved.decisionNote).toBe('Ship it');

    // Repeating with the same Idempotency-Key replays the stored 200 with Idempotent-Replayed: true.
    const rawReplay = await fetch(
      `http://localhost:4000/api/v1/businesses/${dental}/approvals/${first.id}/approve`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer mock-token',
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ note: 'Ship it' }),
      },
    );
    expect(rawReplay.status).toBe(200);
    expect(rawReplay.headers.get(IDEMPOTENT_REPLAYED_HEADER)).toBe('true');

    // A new key on the already-decided approval answers 409 approval_not_pending.
    const conflictErr = await failure(
      api.rejectApproval(dental, first.id, { note: 'Too late' }, crypto.randomUUID()),
    );
    expect(approvalConflict(conflictErr)).toEqual({
      reason: 'approval_not_pending',
      status: 'approved',
    });

    // Viewer at Metro Fitness cannot approve or reject.
    const fitness = businessNamed('Metro Fitness');
    const fitnessApprovals = getMockApprovals(db);
    expect(fitnessApprovals.length).toBeGreaterThan(0);
    const forbiddenErr = await failure(
      api.approveApproval(fitness, first.id, {}, crypto.randomUUID()),
    );
    expect(forbiddenErr.code).toBe('FORBIDDEN');
  });

  it('handles notifications unread count, mark-read, mark-all, and unknown types', async () => {
    const dental = businessNamed('Sunrise Dental');
    getMockNotifications(db).push({
      id: '01938f2a-7c4e-7a10-9b3d-2f1e0c5d9999',
      businessId: dental,
      userId: db.currentUserId,
      type: 'future.custom_event',
      title: 'Custom future notification',
      body: 'Still rendered generically.',
      link: null,
      entity: null,
      readAt: null,
      createdAt: new Date().toISOString(),
    });

    const initialCount = await api.getUnreadNotificationCount(dental);
    expect(initialCount.count).toBe(2);

    const list = await api.listNotifications(dental, { unread: 'true' });
    expect(list.data.some((n) => n.type === 'future.custom_event')).toBe(true);

    await api.markNotificationRead(dental, list.data[0]?.id ?? '');
    // Safe to repeat (204).
    await api.markNotificationRead(dental, list.data[0]?.id ?? '');
    expect((await api.getUnreadNotificationCount(dental)).count).toBe(1);

    await api.markAllNotificationsRead(dental);
    expect((await api.getUnreadNotificationCount(dental)).count).toBe(0);
  });

  it('filters activity log by actorType, date range, and enforces 400/404 rules', async () => {
    const dental = businessNamed('Sunrise Dental');
    const aiOnly = await api.listActivity(dental, { actorType: 'ai' });
    expect(aiOnly.data).toHaveLength(1);
    expect(aiOnly.data[0]?.reason).toBeTruthy();

    const badRange = await failure(
      api.listActivity(dental, {
        from: '2026-12-16T00:00:00.000Z',
        to: '2026-12-16T00:00:00.000Z',
      }),
    );
    expect(badRange.code).toBe('VALIDATION_ERROR');

    const otherBusiness = await failure(api.listActivity(businessNamed('Lotus Yoga Studio')));
    expect(otherBusiness.code).toBe('NOT_FOUND');
  });
});
