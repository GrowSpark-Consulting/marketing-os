/**
 * Invitations: create, list, revoke, accept (Week 1 plan day 3). Success, invalid input, wrong
 * role, another business (404), role escalation, expired / reused / revoked / wrong-email / tampered
 * tokens, recent-login check for Owner invitations, rate limits.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  invitationListSchema,
  invitationSchema,
  type InvitationResponse,
} from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryRateLimitStore } from '../auth/rate-limit.js';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const admin = h.user('admin');
const editor = h.user('editor');
const viewer = h.user('viewer');
const outsider = h.user('outsider');
let businessId: string;
let otherBusinessId: string;

const auth = (u: TestUser, token = u.token) => ({ Authorization: `Bearer ${token}` });
const invitations = (id = businessId) => `/api/v1/businesses/${id}/invitations`;

async function invite(by: TestUser, email: string, role: string, token = by.token) {
  return request(h.app).post(invitations()).set(auth(by, token)).send({ email, role });
}

async function accept(u: TestUser, token: string) {
  return request(h.app).post('/api/v1/invitations/accept').set(auth(u)).send({ token });
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Invite Co')).id;
  otherBusinessId = (await h.createBusiness(outsider, 'Elsewhere Ltd')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
});

afterAll(() => h.close());

describe('POST /businesses/{id}/invitations', () => {
  it('creates a pending invitation and emails the link; the token is never in the response', async () => {
    const guest = h.user('guest1');
    const res = await invite(admin, guest.email.toUpperCase(), 'editor');
    expect(res.status).toBe(201);
    const body = invitationSchema.parse(res.body);
    expect(body).toMatchObject({ email: guest.email, role: 'editor', status: 'pending' });
    const days = (Date.parse(body.expiresAt) - h.clock.now.getTime()) / 86_400_000;
    expect(days).toBeCloseTo(7, 5);

    const token = await h.invitationTokenFor(guest.email);
    expect(token).toMatch(new RegExp(`^${body.id}\\.[A-Za-z0-9_-]{43}$`));
    expect(JSON.stringify(res.body)).not.toContain(token.split('.')[1]);
    const mail = h.emails.at(-1);
    expect(mail?.subject).toContain('Invite Co');
    expect(mail?.text).toContain(`http://app.test/invitations/accept#token=${token}`);
  });

  it.each([
    ['editor', editor],
    ['viewer', viewer],
  ] as const)('%s cannot invite (403)', async (_r, u) => {
    expectError(await invite(u, 'x@example.com', 'viewer'), 403, 'FORBIDDEN', 'role_not_allowed');
  });

  it('nobody invites with a role higher than their own: an Admin cannot invite an Owner', async () => {
    expectError(
      await invite(admin, 'boss@example.com', 'owner'),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
    const sameRank = await invite(admin, `peer.${h.run}@example.com`, 'admin');
    expect(sameRank.status).toBe(201);
  });

  it('inviting an Owner needs a recent sign-in', async () => {
    const email = `co-owner.${h.run}@example.com`;
    expectError(
      await invite(owner, email, 'owner', owner.staleToken),
      403,
      'FORBIDDEN',
      'reauth_required',
    );
    expect((await invite(owner, email, 'owner')).status).toBe(201);
  });

  it.each([
    ['bad email', { email: 'not-an-email', role: 'viewer' }],
    ['unknown role', { email: 'a@example.com', role: 'god' }],
    ['missing role', { email: 'a@example.com' }],
    ['extra field', { email: 'a@example.com', role: 'viewer', businessId: randomUUID() }],
  ])('rejects invalid input: %s', async (_n, body) => {
    const res = await request(h.app).post(invitations()).set(auth(owner)).send(body);
    expectError(res, 400, 'VALIDATION_ERROR');
  });

  it('refuses an existing member and a second pending invitation (409)', async () => {
    expectError(await invite(owner, editor.email, 'viewer'), 409, 'CONFLICT', 'already_member');
    const email = `twice.${h.run}@example.com`;
    expect((await invite(owner, email, 'viewer')).status).toBe(201);
    expectError(await invite(owner, email, 'editor'), 409, 'CONFLICT', 'invitation_pending');
  });

  it('another business is 404 and nothing is created or sent', async () => {
    await h.deliverEmails();
    const sent = h.emails.length;
    const res = await request(h.app)
      .post(invitations(otherBusinessId))
      .set(auth(owner))
      .send({ email: 'intruder@example.com', role: 'owner' });
    expectError(res, 404, 'NOT_FOUND');
    await h.deliverEmails();
    expect(h.emails.length).toBe(sent);
  });
});

describe('GET /businesses/{id}/invitations', () => {
  it('any member lists invitations, filtered by status and paginated', async () => {
    const all = await request(h.app).get(`${invitations()}?limit=100`).set(auth(viewer));
    expect(all.status).toBe(200);
    const list = invitationListSchema.parse(all.body).data;
    expect(list.length).toBeGreaterThan(3);
    const pending = invitationListSchema.parse(
      (await request(h.app).get(`${invitations()}?status=pending&limit=100`).set(auth(viewer)))
        .body,
    ).data;
    expect(pending.every((i) => i.status === 'pending')).toBe(true);
    const accepted = invitationListSchema.parse(
      (await request(h.app).get(`${invitations()}?status=accepted&limit=100`).set(auth(viewer)))
        .body,
    ).data;
    expect(accepted.map((i) => i.email)).toEqual(
      expect.arrayContaining([admin.email, editor.email, viewer.email]),
    );
    const page = invitationListSchema.parse(
      (await request(h.app).get(`${invitations()}?limit=1`).set(auth(owner))).body,
    );
    expect(page.data).toHaveLength(1);
    expect(page.nextCursor).toBe(page.data[0]?.id);
  });

  it.each(['status=lost', 'limit=500', 'cursor=1'])('rejects invalid query %s', async (q) => {
    expectError(
      await request(h.app).get(`${invitations()}?${q}`).set(auth(owner)),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('another business is 404 with no data', async () => {
    const res = await request(h.app).get(invitations(otherBusinessId)).set(auth(owner));
    expectError(res, 404, 'NOT_FOUND');
  });
});

describe('DELETE /businesses/{id}/invitations/{invitationId}', () => {
  it('an Admin cancels an invitation; the token then stops working', async () => {
    const guest = h.user('cancelled');
    const created = invitationSchema.parse((await invite(admin, guest.email, 'viewer')).body);
    const token = await h.invitationTokenFor(guest.email);
    const res = await request(h.app).delete(`${invitations()}/${created.id}`).set(auth(admin));
    expect(res.status).toBe(204);
    // Cancelling twice gives the same result.
    expect(
      (await request(h.app).delete(`${invitations()}/${created.id}`).set(auth(admin))).status,
    ).toBe(204);
    expectError(await accept(guest, token), 409, 'CONFLICT', 'invitation_revoked');
  });

  it('an invitation cancelled before its email job runs is never emailed (day 5, outbox)', async () => {
    const guest = h.user('cancelled-early');
    const created = invitationSchema.parse((await invite(owner, guest.email, 'viewer')).body);
    expect(
      (await request(h.app).delete(`${invitations()}/${created.id}`).set(auth(owner))).status,
    ).toBe(204);
    await h.deliverEmails();
    expect(h.emails.some((m) => m.to === guest.email)).toBe(false);
  });

  it('Editor cannot cancel; an Admin cannot cancel an Owner invitation', async () => {
    const pending = invitationListSchema.parse(
      (await request(h.app).get(`${invitations()}?status=pending&limit=100`).set(auth(owner))).body,
    ).data;
    const ownerInvite = pending.find((i) => i.role === 'owner') as InvitationResponse;
    const other = pending.find((i) => i.role !== 'owner') as InvitationResponse;
    expectError(
      await request(h.app).delete(`${invitations()}/${other.id}`).set(auth(editor)),
      403,
      'FORBIDDEN',
    );
    expectError(
      await request(h.app).delete(`${invitations()}/${ownerInvite.id}`).set(auth(admin)),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
  });

  it("another business's invitation, an unknown and a malformed ID are 404", async () => {
    const theirs = invitationSchema.parse(
      (
        await request(h.app)
          .post(invitations(otherBusinessId))
          .set(auth(outsider))
          .send({ email: `theirs.${h.run}@example.com`, role: 'viewer' })
      ).body,
    );
    for (const id of [theirs.id, randomUUID(), 'abc']) {
      expectError(
        await request(h.app).delete(`${invitations()}/${id}`).set(auth(owner)),
        404,
        'NOT_FOUND',
      );
    }
    const still = await request(h.app)
      .get(`${invitations(otherBusinessId)}?status=pending`)
      .set(auth(outsider));
    expect((still.body as { data: InvitationResponse[] }).data.map((i) => i.id)).toContain(
      theirs.id,
    );
  });
});

describe('POST /invitations/accept', () => {
  it('the invited person joins with the invited role, once', async () => {
    const guest = h.user('joiner');
    await invite(owner, guest.email, 'editor');
    const token = await h.invitationTokenFor(guest.email);
    const res = await accept(guest, token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: businessId,
      name: 'Invite Co',
      slug: expect.any(String) as string,
      role: 'editor',
    });
    expectError(await accept(guest, token), 409, 'CONFLICT', 'invitation_used');
    expect(
      (await request(h.app).get(`/api/v1/businesses/${businessId}`).set(auth(guest))).status,
    ).toBe(200);
  });

  it('a different signed-in email is refused and the invitation stays usable', async () => {
    const guest = h.user('rightful');
    const thief = h.user('thief');
    await invite(owner, guest.email, 'admin');
    const token = await h.invitationTokenFor(guest.email);
    expectError(await accept(thief, token), 403, 'FORBIDDEN', 'email_mismatch');
    expectError(
      await request(h.app).get(`/api/v1/businesses/${businessId}`).set(auth(thief)),
      404,
      'NOT_FOUND',
    );
    expect((await accept(guest, token)).status).toBe(200);
  });

  it('an expired invitation (after 7 days) is refused', async () => {
    const guest = h.user('late');
    await invite(owner, guest.email, 'viewer');
    const token = await h.invitationTokenFor(guest.email);
    const realNow = h.clock.now;
    h.clock.now = new Date(realNow.getTime() + 7 * 86_400_000 + 1);
    try {
      expectError(await accept(guest, token), 409, 'CONFLICT', 'invitation_expired');
      // An expired invitation no longer blocks a new one.
      expect((await invite(owner, guest.email, 'viewer')).status).toBe(201);
    } finally {
      h.clock.now = realNow;
    }
  });

  it('a tampered secret or an unknown invitation looks like "not found"', async () => {
    const guest = h.user('tamper');
    await invite(owner, guest.email, 'viewer');
    const [id] = (await h.invitationTokenFor(guest.email)).split('.') as [string];
    const forged = `${id}.${randomBytes(32).toString('base64url')}`;
    expectError(await accept(guest, forged), 404, 'NOT_FOUND');
    expectError(
      await accept(guest, `${randomUUID()}.${randomBytes(32).toString('base64url')}`),
      404,
      'NOT_FOUND',
    );
  });

  it.each([
    ['missing token', {}],
    ['not a token', { token: 'hello' }],
    ['short secret', { token: `${randomUUID()}.abc` }],
  ])('rejects invalid input: %s', async (_n, body) => {
    const res = await request(h.app).post('/api/v1/invitations/accept').set(auth(owner)).send(body);
    expectError(res, 400, 'VALIDATION_ERROR');
  });

  it('needs sign-in', async () => {
    expectError(
      await request(h.app).post('/api/v1/invitations/accept').send({ token: 'x' }),
      401,
      'UNAUTHENTICATED',
    );
  });
});

describe('rate limits', () => {
  it('accept: 10 per user per 15 minutes, then 429 with Retry-After', async () => {
    const limited = createHarness({ rateLimits: createMemoryRateLimitStore() });
    try {
      const u = limited.user('spammer');
      const send = () =>
        request(limited.app)
          .post('/api/v1/invitations/accept')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ token: 'bad' });
      for (let i = 0; i < 10; i += 1) expect((await send()).status).toBe(400);
      const res = await send();
      expectError(res, 429, 'RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await limited.close();
    }
  });

  it('invitation create: 30 per user per hour', async () => {
    const limited = createHarness({ rateLimits: createMemoryRateLimitStore() });
    try {
      const boss = limited.user('boss');
      const biz = await limited.createBusiness(boss);
      const send = (n: number) =>
        request(limited.app)
          .post(`/api/v1/businesses/${biz.id}/invitations`)
          .set('Authorization', `Bearer ${boss.token}`)
          .send({ email: `n${n}.${limited.run}@example.com`, role: 'viewer' });
      for (let i = 0; i < 30; i += 1) expect((await send(i)).status).toBe(201);
      expectError(await send(30), 429, 'RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});
