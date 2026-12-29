/**
 * Deleting a business through the API (D36): who may, what it does at once, that every route of a locked business
 * refuses everybody, and changing one's mind. What the jobs do is tested in apps/worker.
 */
import { randomUUID } from 'node:crypto';
import { BUSINESS_LOCKED_REASON, type MeResponse } from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';
import { BUSINESS_ROUTES, type BusinessRouteSpec } from './business-routes.js';

const h = createHarness();
afterAll(() => h.close());

const DAY = 86_400_000;
let count = 0;
async function team() {
  count += 1;
  const n = String(count);
  const owner = h.user(`del-owner-${n}`);
  const admin = h.user(`del-admin-${n}`);
  const viewer = h.user(`del-viewer-${n}`);
  const { id } = await h.createBusiness(owner, `Deletion Co ${n}`);
  await h.addMember(id, owner, admin, 'admin');
  await h.addMember(id, owner, viewer, 'viewer');
  return { id, owner, admin, viewer };
}
const call = (
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  id: string,
  path: string,
  token: string,
  body?: object,
) => {
  const req = request(h.app)
    [method](`/api/v1/businesses/${id}${path}`)
    .set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.send(body);
};
const me = async (user: TestUser) =>
  (
    (await request(h.app).get('/api/v1/me').set('Authorization', `Bearer ${user.token}`))
      .body as MeResponse
  ).businesses;
const db = (id: string) => h.database.forBusiness(id);
const jobs = async (id: string) =>
  (await db(id).outboxEvent.findMany({ where: { sentAt: null } })).map((row) => row.jobName).sort();

describe('asking to delete a business', () => {
  it('is for an Owner who has just signed in; nobody else learns that the business exists', async () => {
    const b = await team();
    const stranger = h.user(`del-stranger-${String(count)}`);
    for (const path of ['/deletion', '/deletion/cancel']) {
      expectError(
        await call('post', b.id, path, b.admin.token),
        403,
        'FORBIDDEN',
        'role_not_allowed',
      );
      expectError(await call('post', b.id, path, b.viewer.token), 403, 'FORBIDDEN');
      expectError(
        await call('post', b.id, path, b.owner.staleToken),
        403,
        'FORBIDDEN',
        'reauth_required',
      );
      expectError(await call('post', b.id, path, stranger.token), 404, 'NOT_FOUND');
      expectError(await call('post', randomUUID(), path, b.owner.token), 404, 'NOT_FOUND');
      expectError(await call('post', 'not-an-id', path, b.owner.token), 404, 'NOT_FOUND');
    }
    expectError(await call('get', b.id, '/deletion', stranger.token), 404, 'NOT_FOUND');
    const status = await call('get', b.id, '/deletion', b.viewer.token);
    expect(status.body).toEqual({ status: 'none', requestedAt: null, dueAt: null, graceDays: 7 });
    expect((await db(b.id).business.findFirstOrThrow()).deletionDueAt).toBeNull();
  });

  it('locks it at once, queues the work, and logs who asked', async () => {
    const b = await team();
    await h.deliverEmails();
    const key = randomUUID();
    const ask = () => call('post', b.id, '/deletion', b.owner.token).set('Idempotency-Key', key);
    const res = await ask();
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const dueAt = new Date(h.clock.now.getTime() + 7 * DAY).toISOString();
    expect(res.body).toEqual({
      status: 'scheduled',
      requestedAt: h.clock.now.toISOString(),
      dueAt,
      graceDays: 7,
    });
    expect((await ask()).headers['idempotent-replayed']).toBe('true');
    expectError(
      await call('post', b.id, '/deletion', b.owner.token),
      409,
      'CONFLICT',
      'deletion_already_scheduled',
    );
    expect(await jobs(b.id)).toEqual([
      'business.deletion_email',
      'business.deletion_stop',
      'business.erase',
      'meta.campaign_pause',
    ]);
    const task = await db(b.id).scheduledTask.findFirstOrThrow({
      where: { kind: 'business.erase' },
    });
    expect(task).toMatchObject({ hidden: true, status: 'scheduled', runAt: new Date(dueAt) });
    const logged = await db(b.id).activityLog.findFirstOrThrow({
      where: { action: 'business.deletion_scheduled' },
    });
    expect(logged).toMatchObject({ actorType: 'user', metadata: { dueAt } });
    expect(logged.actorUserId).not.toBeNull();

    // Only its Owners still see it.
    expect(await me(b.owner)).toEqual([expect.objectContaining({ id: b.id, deletion: { dueAt } })]);
    expect(await me(b.admin)).toEqual([]);
    expect((await call('get', b.id, '/deletion', b.admin.token)).status).toBe(200);
  });
});

describe('a locked business', () => {
  it('refuses every route but the three of the deletion, for every member', async () => {
    const b = await team();
    const other = h.user(`del-other-${String(count)}`);
    expect((await call('post', b.id, '/deletion', b.owner.token)).status).toBe(202);
    const routes: readonly BusinessRouteSpec[] = BUSINESS_ROUTES;
    const open = routes.filter((route) => route.whileLocked === true);
    expect(open.map((route) => route.operation)).toEqual([
      'getBusinessDeletion',
      'scheduleBusinessDeletion',
      'cancelBusinessDeletion',
    ]);
    const wrong: string[] = [];
    for (const route of routes.filter((r) => r.whileLocked !== true)) {
      const path = route.path.replace(/:\w+/g, randomUUID());
      const method = route.method.toLowerCase() as 'get';
      for (const user of [b.owner, b.viewer]) {
        const res = await call(method, b.id, path, user.token, route.sampleBody);
        const { error } = res.body as { error?: { details?: { reason?: string; dueAt?: string } } };
        if (
          res.status !== 403 ||
          error?.details?.reason !== BUSINESS_LOCKED_REASON ||
          error.details.dueAt === undefined
        ) {
          wrong.push(`${route.method} ${route.path}: ${String(res.status)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expectError(await call('get', b.id, '', other.token), 404, 'NOT_FOUND');
  }, 60_000);

  it('lets nobody join, until the deletion is cancelled', async () => {
    const b = await team();
    const late = h.user(`del-late-${String(count)}`);
    await call('post', b.id, '/invitations', b.owner.token, { email: late.email, role: 'viewer' });
    const token = await h.invitationTokenFor(late.email);
    const accept = () =>
      request(h.app)
        .post('/api/v1/invitations/accept')
        .set('Authorization', `Bearer ${late.token}`)
        .send({ token });
    await call('post', b.id, '/deletion', b.owner.token);
    expectError(await accept(), 404, 'NOT_FOUND');
    expect((await call('post', b.id, '/deletion/cancel', b.owner.token)).status).toBe(200);
    expect((await accept()).status).toBe(200);
  });
});

describe('cancelling', () => {
  it('opens the business again and takes back the scheduled erase', async () => {
    const b = await team();
    expectError(
      await call('post', b.id, '/deletion/cancel', b.owner.token),
      409,
      'CONFLICT',
      'deletion_not_scheduled',
    );
    await call('post', b.id, '/deletion', b.owner.token);
    const res = await call('post', b.id, '/deletion/cancel', b.owner.token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'none', dueAt: null });
    expect((await call('get', b.id, '', b.viewer.token)).status).toBe(200);
    expect(await me(b.admin)).toHaveLength(1);
    const task = await db(b.id).scheduledTask.findFirstOrThrow({
      where: { kind: 'business.erase' },
    });
    expect(task).toMatchObject({ status: 'cancelled', queueJobId: null });
    const actions = await db(b.id).activityLog.findMany({
      where: { action: { startsWith: 'business.deletion' } },
      orderBy: { id: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'business.deletion_scheduled',
      'business.deletion_cancelled',
    ]);
    // And it can be asked for again.
    expect((await call('post', b.id, '/deletion', b.owner.token)).status).toBe(202);
  });

  it('is too late once the data is being deleted', async () => {
    const b = await team();
    await call('post', b.id, '/deletion', b.owner.token);
    await db(b.id).business.update({ where: { id: b.id }, data: { eraseStartedAt: h.clock.now } });
    expectError(
      await call('post', b.id, '/deletion/cancel', b.owner.token),
      409,
      'CONFLICT',
      'deletion_started',
    );
    expect((await call('get', b.id, '/deletion', b.owner.token)).body).toMatchObject({
      status: 'deleting',
    });
  });
});
