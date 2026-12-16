/**
 * Members: list, change role, remove (Week 1 plan day 3; D2). Success, invalid input, wrong role,
 * another business (404), last-Owner protection, Admin vs Owner, recent-login check.
 */
import { randomUUID } from 'node:crypto';
import { memberListSchema, type Member } from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const admin = h.user('admin');
const admin2 = h.user('admin2');
const editor = h.user('editor');
const viewer = h.user('viewer');
const outsider = h.user('outsider');
let businessId: string;
let otherBusinessId: string;
let outsiderMemberId: string;
const ids: Record<string, string> = {};

const auth = (u: TestUser, token = u.token) => ({ Authorization: `Bearer ${token}` });
const member = (id: string) => `/api/v1/businesses/${businessId}/members/${id}`;

async function listMembers(u: TestUser): Promise<Member[]> {
  const res = await request(h.app)
    .get(`/api/v1/businesses/${businessId}/members?limit=100`)
    .set(auth(u));
  expect(res.status).toBe(200);
  return memberListSchema.parse(res.body).data;
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Members Co')).id;
  otherBusinessId = (await h.createBusiness(outsider, 'Outsider Co')).id;
  for (const [u, role] of [
    [admin, 'admin'],
    [admin2, 'admin'],
    [editor, 'editor'],
    [viewer, 'viewer'],
  ] as const) {
    ids[role === 'admin' && u === admin2 ? 'admin2' : role] = (
      await h.addMember(businessId, owner, u, role)
    ).id;
  }
  const members = await listMembers(owner);
  ids.owner = members.find((m) => m.email === owner.email)?.id ?? '';
  const outsiderMembers = await request(h.app)
    .get(`/api/v1/businesses/${otherBusinessId}/members`)
    .set(auth(outsider));
  outsiderMemberId = (outsiderMembers.body as { data: Member[] }).data[0]?.id ?? '';
});

afterAll(() => h.close());

describe('GET /businesses/{id}/members', () => {
  it('any member sees every active member with email, name and role', async () => {
    const members = await listMembers(viewer);
    expect(members.map((m) => [m.email, m.role])).toEqual(
      expect.arrayContaining([
        [owner.email, 'owner'],
        [admin.email, 'admin'],
        [editor.email, 'editor'],
        [viewer.email, 'viewer'],
      ]),
    );
  });

  it('paginates with a cursor', async () => {
    const first = await request(h.app)
      .get(`/api/v1/businesses/${businessId}/members?limit=2`)
      .set(auth(owner));
    const page1 = memberListSchema.parse(first.body);
    expect(page1.data).toHaveLength(2);
    expect(page1.nextCursor).toBe(page1.data[1]?.id);
    const second = await request(h.app)
      .get(`/api/v1/businesses/${businessId}/members?limit=100&cursor=${page1.nextCursor ?? ''}`)
      .set(auth(owner));
    const page2 = memberListSchema.parse(second.body);
    expect(page2.nextCursor).toBeNull();
    expect(page2.data.map((m) => m.id)).not.toContain(page1.data[0]?.id);
    expect(page1.data.length + page2.data.length).toBe(5);
  });

  it.each(['limit=0', 'limit=101', 'cursor=abc'])('rejects invalid query %s', async (q) => {
    const res = await request(h.app)
      .get(`/api/v1/businesses/${businessId}/members?${q}`)
      .set(auth(owner));
    expectError(res, 400, 'VALIDATION_ERROR');
  });

  it('another business is 404 with no data', async () => {
    const res = await request(h.app)
      .get(`/api/v1/businesses/${otherBusinessId}/members`)
      .set(auth(owner));
    expectError(res, 404, 'NOT_FOUND');
    expect(JSON.stringify(res.body)).not.toContain(outsider.email);
  });
});

describe('PATCH /businesses/{id}/members/{memberId}', () => {
  it('an Admin changes an Editor to Viewer and back', async () => {
    const res = await request(h.app)
      .patch(member(ids.editor ?? ''))
      .set(auth(admin))
      .send({
        role: 'viewer',
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: ids.editor, email: editor.email, role: 'viewer' });
    const back = await request(h.app)
      .patch(member(ids.editor ?? ''))
      .set(auth(admin))
      .send({
        role: 'editor',
      });
    expect(back.body).toMatchObject({ role: 'editor' });
  });

  it.each([
    ['editor', editor],
    ['viewer', viewer],
  ] as const)('%s cannot change roles (403)', async (_r, u) => {
    const res = await request(h.app)
      .patch(member(ids.viewer ?? ''))
      .set(auth(u))
      .send({
        role: 'editor',
      });
    expectError(res, 403, 'FORBIDDEN', 'role_not_allowed');
  });

  it('an Admin cannot change an Owner, nor make anyone Owner', async () => {
    expectError(
      await request(h.app)
        .patch(member(ids.owner ?? ''))
        .set(auth(admin))
        .send({ role: 'admin' }),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
    expectError(
      await request(h.app)
        .patch(member(ids.viewer ?? ''))
        .set(auth(admin))
        .send({ role: 'owner' }),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
  });

  it('making someone Owner needs a recent sign-in (reauth_required), then works', async () => {
    const stale = await request(h.app)
      .patch(member(ids.admin2 ?? ''))
      .set(auth(owner, owner.staleToken))
      .send({ role: 'owner' });
    expectError(stale, 403, 'FORBIDDEN', 'reauth_required');
    expect(stale.body).toMatchObject({ error: { details: { maxAgeMinutes: 10 } } });
    const unknown = await request(h.app)
      .patch(member(ids.admin2 ?? ''))
      .set(auth(owner, owner.issue({ lastSignInAt: null })))
      .send({ role: 'owner' });
    expectError(unknown, 403, 'FORBIDDEN', 'reauth_required');

    const fresh = await request(h.app)
      .patch(member(ids.admin2 ?? ''))
      .set(auth(owner))
      .send({ role: 'owner' });
    expect(fresh.status).toBe(200);
    expect(fresh.body).toMatchObject({ role: 'owner' });
  });

  it('keeps at least one Owner: the last Owner cannot step down', async () => {
    // Two Owners now (owner, admin2). admin2 steps down to Admin: allowed.
    const down = await request(h.app)
      .patch(member(ids.admin2 ?? ''))
      .set(auth(admin2))
      .send({ role: 'admin' });
    expect(down.status, JSON.stringify(down.body)).toBe(200);
    // Now owner is the only Owner.
    const last = await request(h.app)
      .patch(member(ids.owner ?? ''))
      .set(auth(owner))
      .send({ role: 'admin' });
    expectError(last, 409, 'CONFLICT', 'last_owner');
    expect((await listMembers(owner)).find((m) => m.id === ids.owner)?.role).toBe('owner');
  });

  it('two Owners demoting each other at the same moment still leave one Owner', async () => {
    const res1 = await request(h.app)
      .patch(member(ids.admin2 ?? ''))
      .set(auth(owner))
      .send({ role: 'owner' });
    expect(res1.status).toBe(200);
    const results = await Promise.all([
      request(h.app)
        .patch(member(ids.admin2 ?? ''))
        .set(auth(owner))
        .send({ role: 'admin' }),
      request(h.app)
        .patch(member(ids.owner ?? ''))
        .set(auth(admin2))
        .send({ role: 'admin' }),
    ]);
    const owners = (await listMembers(owner)).filter((m) => m.role === 'owner');
    expect(owners).toHaveLength(1);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    // Restore: owner is Owner, admin2 is Admin.
    const ownerNow = owners[0]?.email === owner.email ? owner : admin2;
    if (ownerNow === admin2) {
      await request(h.app)
        .patch(member(ids.owner ?? ''))
        .set(auth(admin2))
        .send({ role: 'owner' });
      await request(h.app)
        .patch(member(ids.admin2 ?? ''))
        .set(auth(owner))
        .send({ role: 'admin' });
    }
  });

  it.each([
    ['unknown role', { role: 'superuser' }],
    ['no role', {}],
    ['extra field', { role: 'viewer', status: 'active' }],
  ])('rejects invalid input: %s', async (_n, body) => {
    const res = await request(h.app)
      .patch(member(ids.viewer ?? ''))
      .set(auth(owner))
      .send(body);
    expectError(res, 400, 'VALIDATION_ERROR');
  });

  it("another business's member, an unknown ID or a malformed ID is 404 and changes nothing", async () => {
    for (const id of [outsiderMemberId, randomUUID(), 'x']) {
      const res = await request(h.app).patch(member(id)).set(auth(owner)).send({ role: 'viewer' });
      expectError(res, 404, 'NOT_FOUND');
    }
    const theirs = await request(h.app)
      .get(`/api/v1/businesses/${otherBusinessId}/members`)
      .set(auth(outsider));
    expect(theirs.body).toMatchObject({ data: [{ id: outsiderMemberId, role: 'owner' }] });
  });
});

describe('DELETE /businesses/{id}/members/{memberId}', () => {
  it('Editor and Viewer cannot remove members; an Admin cannot remove an Owner', async () => {
    expectError(
      await request(h.app)
        .delete(member(ids.viewer ?? ''))
        .set(auth(editor)),
      403,
      'FORBIDDEN',
    );
    expectError(
      await request(h.app)
        .delete(member(ids.editor ?? ''))
        .set(auth(viewer)),
      403,
      'FORBIDDEN',
    );
    expectError(
      await request(h.app)
        .delete(member(ids.owner ?? ''))
        .set(auth(admin)),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
  });

  it('the last Owner cannot be removed', async () => {
    expectError(
      await request(h.app)
        .delete(member(ids.owner ?? ''))
        .set(auth(owner)),
      409,
      'CONFLICT',
      'last_owner',
    );
  });

  it("another business's member is 404", async () => {
    expectError(
      await request(h.app).delete(member(outsiderMemberId)).set(auth(owner)),
      404,
      'NOT_FOUND',
    );
  });

  it('an Admin removes a Viewer: access ends at once (404), and /me no longer lists it', async () => {
    const res = await request(h.app)
      .delete(member(ids.viewer ?? ''))
      .set(auth(admin));
    expect(res.status).toBe(204);
    expectError(
      await request(h.app).get(`/api/v1/businesses/${businessId}`).set(auth(viewer)),
      404,
      'NOT_FOUND',
    );
    const me = await request(h.app).get('/api/v1/me').set(auth(viewer));
    expect(me.body).toMatchObject({ businesses: [] });
    // Removing again: not an active member any more.
    expectError(
      await request(h.app)
        .delete(member(ids.viewer ?? ''))
        .set(auth(admin)),
      404,
      'NOT_FOUND',
    );
  });

  it('a removed member who is invited again gets the membership back with the new role', async () => {
    const again = await h.addMember(businessId, owner, viewer, 'editor');
    expect(again).toMatchObject({ id: ids.viewer, role: 'editor' });
  });
});
