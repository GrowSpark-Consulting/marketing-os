/**
 * The action gateway, Approvals inbox, notifications and Idempotency-Key through the API (Week 1 plan
 * day 6; CLAUDE.md rule 23: success, invalid input, wrong role, another business's data; D15, D16).
 * The gateway's rules themselves are tested in packages/gateway (gateway.integration.test.ts).
 */
import {
  actionResultSchema,
  approvalListSchema,
  approvalSchema,
  notificationListSchema,
  unreadCountSchema,
  type Approval,
  type ApprovalList,
  type NotificationList,
} from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('ap-owner');
const admin = h.user('ap-admin');
const editor = h.user('ap-editor');
const editor2 = h.user('ap-editor2');
const viewer = h.user('ap-viewer');
const outsider = h.user('ap-outsider');
let businessId: string;
let otherBusinessId: string;

const base = (id = businessId) => `/api/v1/businesses/${id}`;
const get = (as: TestUser, path: string, id = businessId) =>
  request(h.app)
    .get(`${base(id)}${path}`)
    .set('Authorization', `Bearer ${as.token}`);
const post = (as: TestUser, path: string, body?: object, id = businessId) => {
  const req = request(h.app)
    .post(`${base(id)}${path}`)
    .set('Authorization', `Bearer ${as.token}`);
  return body === undefined ? req : req.send(body);
};

/** An Editor's fake broadcast: a pending approval. */
async function requestBroadcast(as: TestUser = editor, recipients = 10): Promise<Approval> {
  const res = await post(as, '/actions', { type: 'test.broadcast', input: { recipients } });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const result = actionResultSchema.parse(res.body);
  if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
  return result.approval;
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Approvals Co')).id;
  otherBusinessId = (await h.createBusiness(outsider, 'Other Approvals Co')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, editor2, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
});

afterAll(() => h.close());

describe('POST …/actions', () => {
  it("an Editor's approval-class action → 202 pending_approval with the approval", async () => {
    const approval = await requestBroadcast(editor, 25);
    expect(approval).toMatchObject({
      actionType: 'test.broadcast',
      status: 'pending',
      title: 'Test broadcast to 25 people',
      requestedBy: { type: 'user', name: editor.name },
      decidedBy: null,
      jobId: null,
    });
    // The stored action input never leaves the server.
    expect(Object.keys(approval)).not.toContain('payload');
  });

  it("an Owner's own action runs self-approved → 202 queued", async () => {
    const res = await post(owner, '/actions', {
      type: 'test.broadcast',
      input: { recipients: 2 },
      reason: 'Launch day',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(actionResultSchema.parse(res.body)).toMatchObject({
      outcome: 'queued',
      selfApproved: true,
    });
  });

  it('invalid input → 400', async () => {
    for (const body of [
      { type: 'test.broadcast', input: { recipients: 0 } },
      { type: 'test.broadcast', input: { recipients: 1, extra: true } },
      { type: 'test.nope', input: {} },
      { type: 'test.broadcast', input: { recipients: 1 }, reason: '' },
      { type: 'test.broadcast', input: { recipients: 1 }, reason: 'x'.repeat(1001) },
      {},
    ]) {
      expectError(await post(editor, '/actions', body), 400, 'VALIDATION_ERROR');
    }
  });

  it('a Viewer → 403; another business → 404', async () => {
    const body = { type: 'test.broadcast', input: { recipients: 1 } };
    expectError(await post(viewer, '/actions', body), 403, 'FORBIDDEN', 'role_not_allowed');
    expectError(await post(owner, '/actions', body, otherBusinessId), 404, 'NOT_FOUND');
  });
});

describe('GET …/approvals and …/approvals/{approvalId}', () => {
  it('every role sees the inbox, pending first; one item by ID', async () => {
    const approval = await requestBroadcast();
    for (const as of [owner, admin, editor, viewer]) {
      const res = await get(as, '/approvals?limit=100');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const list = approvalListSchema.parse(res.body);
      expect(list.data.map((a) => a.id)).toContain(approval.id);
      const statuses = list.data.map((a) => a.status);
      expect(
        statuses.slice(0, statuses.lastIndexOf('pending') + 1).every((s) => s === 'pending'),
      ).toBe(true);
    }
    const one = await get(viewer, `/approvals/${approval.id}`);
    expect(one.status).toBe(200);
    expect(approvalSchema.parse(one.body)).toEqual(approval);
  });

  it('filters by status and pages with a cursor', async () => {
    await requestBroadcast();
    await requestBroadcast();
    const first = await get(owner, '/approvals?status=pending&limit=1');
    const page1 = first.body as ApprovalList;
    expect(page1.data).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();
    const second = await get(
      owner,
      `/approvals?status=pending&limit=1&cursor=${page1.nextCursor ?? ''}`,
    );
    const page2 = second.body as ApprovalList;
    expect(page2.data[0]?.id).not.toBe(page1.data[0]?.id);
    expect(page2.data.every((a) => a.status === 'pending')).toBe(true);
  });

  it('invalid query → 400; an unknown or malformed ID → 404; another business → 404', async () => {
    for (const query of ['?status=done', '?limit=0', '?limit=101', '?cursor=bad']) {
      expectError(await get(owner, `/approvals${query}`), 400, 'VALIDATION_ERROR');
    }
    expectError(await get(owner, '/approvals/not-a-uuid'), 404, 'NOT_FOUND');
    expectError(
      await get(owner, '/approvals/01980000-0000-7000-8000-000000000000'),
      404,
      'NOT_FOUND',
    );
    expectError(await get(owner, '/approvals', otherBusinessId), 404, 'NOT_FOUND');
    const approval = await requestBroadcast();
    expectError(
      await get(outsider, `/approvals/${approval.id}`, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('POST …/approvals/{approvalId}/approve', () => {
  it('an Admin approves → 200; a second click → 409 approval_not_pending', async () => {
    const approval = await requestBroadcast();
    const res = await post(admin, `/approvals/${approval.id}/approve`, { note: 'Go' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(approvalSchema.parse(res.body)).toMatchObject({
      status: 'approved',
      decidedBy: { name: admin.name },
      decisionNote: 'Go',
      jobId: `action-${approval.id}`,
    });
    expectError(
      await post(admin, `/approvals/${approval.id}/approve`),
      409,
      'CONFLICT',
      'approval_not_pending',
    );
    // The fake broadcast runs once.
    await h.deliverEmails();
    const log = await get(owner, `/activity?action=test.broadcast.sent&limit=100`);
    const sent = (log.body as { data: { metadata: { approvalId?: string } }[] }).data.filter(
      (e) => e.metadata.approvalId === approval.id,
    );
    expect(sent).toHaveLength(1);
  });

  it('an empty body is fine; an invalid one → 400', async () => {
    const approval = await requestBroadcast();
    for (const body of [{ note: '' }, { note: 'x'.repeat(1001) }, { extra: 1 }]) {
      expectError(
        await post(owner, `/approvals/${approval.id}/approve`, body),
        400,
        'VALIDATION_ERROR',
      );
    }
    expect((await post(owner, `/approvals/${approval.id}/approve`)).status).toBe(200);
  });

  it('an Editor or a Viewer → 403; another business → 404', async () => {
    const approval = await requestBroadcast();
    for (const as of [editor, viewer]) {
      expectError(
        await post(as, `/approvals/${approval.id}/approve`, {}),
        403,
        'FORBIDDEN',
        'role_not_allowed',
      );
    }
    expectError(
      await post(outsider, `/approvals/${approval.id}/approve`, {}, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    const still = await get(owner, `/approvals/${approval.id}`);
    expect((still.body as Approval).status).toBe('pending');
  });

  it('an Admin who became an Editor, or left, after the request can no longer approve it (Week 10)', async () => {
    const demoted = h.user('ap-demoted');
    const { id: memberId } = await h.addMember(businessId, owner, demoted, 'admin');
    const approval = await requestBroadcast();
    const member = `${base()}/members/${memberId}`;
    const changed = await request(h.app)
      .patch(member)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ role: 'editor' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expectError(
      await post(demoted, `/approvals/${approval.id}/approve`, {}),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
    const removed = await request(h.app)
      .delete(member)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(removed.status).toBeLessThan(300);
    expectError(await post(demoted, `/approvals/${approval.id}/approve`, {}), 404, 'NOT_FOUND');
    const still = (await get(owner, `/approvals/${approval.id}`)).body as Approval;
    expect(still.status).toBe('pending');
  });

  it('after expiry → 409 approval_expired', async () => {
    const approval = await requestBroadcast();
    const start = h.clock.now;
    try {
      h.clock.now = new Date(start.getTime() + 73 * 60 * 60 * 1000);
      expectError(
        await post(owner, `/approvals/${approval.id}/approve`, {}),
        409,
        'CONFLICT',
        'approval_expired',
      );
    } finally {
      h.clock.now = start;
    }
    expect(((await get(owner, `/approvals/${approval.id}`)).body as Approval).status).toBe(
      'expired',
    );
  });
});

describe('POST …/approvals/{approvalId}/reject', () => {
  it('an Owner rejects with a note → 200', async () => {
    const approval = await requestBroadcast();
    const res = await post(owner, `/approvals/${approval.id}/reject`, { note: '  Not now  ' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(approvalSchema.parse(res.body)).toMatchObject({
      status: 'rejected',
      decisionNote: 'Not now',
    });
  });

  it('without a note, or with a blank or too long one → 400', async () => {
    const approval = await requestBroadcast();
    for (const body of [{}, { note: '   ' }, { note: 'x'.repeat(1001) }]) {
      expectError(
        await post(owner, `/approvals/${approval.id}/reject`, body),
        400,
        'VALIDATION_ERROR',
      );
    }
  });

  it('an Editor or a Viewer → 403; another business → 404', async () => {
    const approval = await requestBroadcast();
    for (const as of [editor, viewer]) {
      expectError(
        await post(as, `/approvals/${approval.id}/reject`, { note: 'No' }),
        403,
        'FORBIDDEN',
      );
    }
    expectError(
      await post(outsider, `/approvals/${approval.id}/reject`, { note: 'No' }, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('POST …/approvals/{approvalId}/cancel', () => {
  it('the requester cancels → 200; again → 409', async () => {
    const approval = await requestBroadcast(editor);
    const res = await post(editor, `/approvals/${approval.id}/cancel`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(approvalSchema.parse(res.body).status).toBe('cancelled');
    expectError(
      await post(editor, `/approvals/${approval.id}/cancel`, {}),
      409,
      'CONFLICT',
      'approval_not_pending',
    );
  });

  it('another Editor or a Viewer → 403; an Admin may; another business → 404', async () => {
    const approval = await requestBroadcast(editor);
    expectError(
      await post(editor2, `/approvals/${approval.id}/cancel`, {}),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
    expectError(await post(viewer, `/approvals/${approval.id}/cancel`, {}), 403, 'FORBIDDEN');
    expectError(
      await post(outsider, `/approvals/${approval.id}/cancel`, {}, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    expect((await post(admin, `/approvals/${approval.id}/cancel`, {})).status).toBe(200);
  });
});

describe('notifications', () => {
  /** A fresh member who only gets the notifications of this test. */
  async function freshAdmin(label: string): Promise<TestUser> {
    const user = h.user(label);
    await h.addMember(businessId, owner, user, 'admin');
    return user;
  }

  it('list, unread filter and unread count; mark one read (repeatable); mark all read', async () => {
    const me = await freshAdmin('ap-notify');
    const first = await requestBroadcast();
    const second = await requestBroadcast();

    const res = await get(me, '/notifications');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = notificationListSchema.parse(res.body);
    expect(list.data.map((n) => n.entity?.id)).toEqual([second.id, first.id]);
    expect(list.data[0]).toMatchObject({
      type: 'approval.requested',
      link: `/b/${businessId}/approvals?approvalId=${second.id}`,
      readAt: null,
    });
    const count = async () =>
      unreadCountSchema.parse((await get(me, '/notifications/unread-count')).body).count;
    expect(await count()).toBe(2);

    const target = list.data[1];
    if (target === undefined) throw new Error('missing');
    expect((await post(me, `/notifications/${target.id}/read`)).status).toBe(204);
    expect((await post(me, `/notifications/${target.id}/read`)).status).toBe(204);
    expect(await count()).toBe(1);
    const unread = (await get(me, '/notifications?unread=true')).body as NotificationList;
    expect(unread.data.map((n) => n.id)).toEqual([list.data[0]?.id]);

    expect((await post(me, '/notifications/read-all')).status).toBe(204);
    expect(await count()).toBe(0);
    const after = (await get(me, '/notifications')).body as NotificationList;
    expect(after.data.every((n) => n.readAt !== null)).toBe(true);
  });

  it('pages with a cursor', async () => {
    const me = await freshAdmin('ap-notify-page');
    await requestBroadcast();
    await requestBroadcast();
    const page1 = (await get(me, '/notifications?limit=1')).body as NotificationList;
    expect(page1.data).toHaveLength(1);
    const page2 = (await get(me, `/notifications?limit=1&cursor=${page1.nextCursor ?? ''}`))
      .body as NotificationList;
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0]?.id).not.toBe(page1.data[0]?.id);
  });

  it('every role reads its own; an Editor and a Viewer get none for approvals', async () => {
    for (const as of [editor2, viewer]) {
      const res = await get(as, '/notifications?unread=true');
      expect(res.status).toBe(200);
      expect(
        (res.body as NotificationList).data.filter((n) => n.type === 'approval.requested'),
      ).toEqual([]);
    }
  });

  it("someone else's notification → 404 and stays unread; invalid input → 400", async () => {
    const me = await freshAdmin('ap-notify-own');
    await requestBroadcast();
    const mine = ((await get(me, '/notifications')).body as NotificationList).data[0];
    if (mine === undefined) throw new Error('missing');
    expectError(await post(admin, `/notifications/${mine.id}/read`), 404, 'NOT_FOUND');
    expectError(await post(viewer, `/notifications/${mine.id}/read`), 404, 'NOT_FOUND');
    expectError(await post(me, '/notifications/not-a-uuid/read'), 404, 'NOT_FOUND');
    expect(
      ((await get(me, '/notifications?unread=true')).body as NotificationList).data[0]?.id,
    ).toBe(mine.id);
    for (const query of ['?unread=yes', '?limit=0', '?cursor=bad']) {
      expectError(await get(me, `/notifications${query}`), 400, 'VALIDATION_ERROR');
    }
  });

  it('another business → 404', async () => {
    expectError(await get(owner, '/notifications', otherBusinessId), 404, 'NOT_FOUND');
    expectError(await get(owner, '/notifications/unread-count', otherBusinessId), 404, 'NOT_FOUND');
    expectError(
      await post(owner, '/notifications/read-all', undefined, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('Idempotency-Key', () => {
  const withKey = (as: TestUser, path: string, key: string, body: object) =>
    post(as, path, body).set('Idempotency-Key', key);

  it('replays the first response of a business route, without running it twice', async () => {
    const key = `act-${h.run}`;
    const body = { type: 'test.broadcast', input: { recipients: 7 } };
    const first = await withKey(editor, '/actions', key, body);
    expect(first.status).toBe(202);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    // Same body with keys in another order: the same request.
    const again = await withKey(editor, '/actions', key, {
      input: { recipients: 7 },
      type: 'test.broadcast',
    });
    expect(again.status).toBe(202);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);

    const id = (first.body as { approval: Approval }).approval.id;
    const pending = (await get(owner, '/approvals?status=pending&limit=100')).body as ApprovalList;
    expect(
      pending.data.filter((a) => a.title === 'Test broadcast to 7 people').map((a) => a.id),
    ).toEqual([id]);

    // The same key for a different request → 409.
    expectError(
      await withKey(editor, '/actions', key, { type: 'test.broadcast', input: { recipients: 8 } }),
      409,
      'CONFLICT',
      'idempotency_key_reused',
    );
    // Another user's identical key is their own: it runs.
    const theirs = await withKey(editor2, '/actions', key, body);
    expect(theirs.status).toBe(202);
    expect(theirs.headers['idempotent-replayed']).toBeUndefined();
    expect((theirs.body as { approval: Approval }).approval.id).not.toBe(id);
  });

  it('replays an approve click; a failed request is not stored', async () => {
    const approval = await requestBroadcast();
    const key = `approve-${h.run}`;
    const path = `/approvals/${approval.id}/approve`;
    // 400: the key is freed, so a corrected retry with the same key runs.
    expectError(await withKey(owner, path, key, { note: '' }), 400, 'VALIDATION_ERROR');
    const ok = await withKey(owner, path, key, {});
    expect(ok.status).toBe(200);
    const replay = await withKey(owner, path, key, {});
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(ok.body);
    // Without the key, the second click is a conflict.
    expectError(await post(owner, path, {}), 409, 'CONFLICT', 'approval_not_pending');
  });

  it('a wrong role is refused before the key is looked at', async () => {
    const approval = await requestBroadcast();
    expectError(
      await withKey(viewer, `/approvals/${approval.id}/approve`, `viewer-${h.run}`, {}),
      403,
      'FORBIDDEN',
    );
  });

  it('an invalid key → 400', async () => {
    for (const key of ['has space', 'x'.repeat(201), 'ä']) {
      expectError(
        await withKey(editor, '/actions', key, {
          type: 'test.broadcast',
          input: { recipients: 1 },
        }),
        400,
        'VALIDATION_ERROR',
      );
    }
  });

  it('POST /businesses uses the user store: replay, and 409 for a different body', async () => {
    const user = h.user('ap-idem-user');
    const key = `biz-${h.run}`;
    const create = (name: string) =>
      request(h.app)
        .post('/api/v1/businesses')
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', key)
        .send({ name });
    const first = await create('Idem Co');
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await create('Idem Co');
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    expectError(await create('Other Co'), 409, 'CONFLICT', 'idempotency_key_reused');
    const me = await request(h.app).get('/api/v1/me').set('Authorization', `Bearer ${user.token}`);
    expect(me.status).toBe(200);
    expect(
      (me.body as { businesses: { name: string }[] }).businesses.filter(
        (b) => b.name === 'Idem Co',
      ),
    ).toHaveLength(1);
  });
});
