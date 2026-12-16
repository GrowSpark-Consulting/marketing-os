/**
 * Day 3 "done when" (Week 1 plan): with test tokens, user A creates a business, invites user B, B
 * accepts, B's role limits what B can do, and B cannot see any business they do not belong to.
 * Runs the real app on the real database; never calls Clerk.
 */
import { meResponseSchema, type InvitationResponse } from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const userA = h.user('alice');
const userB = h.user('bob');
const stranger = h.user('carol');

const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });

afterAll(() => h.close());

describe('team flow', () => {
  it('A creates a business, invites B as Editor, B accepts and is limited by the role', async () => {
    // A signs in for the first time and creates a business.
    const created = await request(h.app)
      .post('/api/v1/businesses')
      .set(as(userA))
      .send({ name: 'GrowSpark Test' });
    expect(created.status).toBe(201);
    const businessId = (created.body as { id: string }).id;

    // A stranger's own business, which B must never see.
    const strangers = await request(h.app)
      .post('/api/v1/businesses')
      .set(as(stranger))
      .send({ name: 'Stranger Things Ltd' });
    const strangerBusinessId = (strangers.body as { id: string }).id;

    // A invites B as Editor; the link arrives by email.
    const invited = await request(h.app)
      .post(`/api/v1/businesses/${businessId}/invitations`)
      .set(as(userA))
      .send({ email: userB.email, role: 'editor' });
    expect(invited.status).toBe(201);
    expect((invited.body as InvitationResponse).status).toBe('pending');
    const token = await h.invitationTokenFor(userB.email);

    // Before accepting, B cannot see the business.
    expectError(
      await request(h.app).get(`/api/v1/businesses/${businessId}`).set(as(userB)),
      404,
      'NOT_FOUND',
    );

    // B accepts.
    const accepted = await request(h.app)
      .post('/api/v1/invitations/accept')
      .set(as(userB))
      .send({ token });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ id: businessId, role: 'editor' });

    // B's /me lists exactly that business with the Editor role.
    const me = meResponseSchema.parse((await request(h.app).get('/api/v1/me').set(as(userB))).body);
    expect(me.businesses).toEqual([
      {
        id: businessId,
        name: 'GrowSpark Test',
        slug: expect.any(String) as string,
        role: 'editor',
      },
    ]);

    // As Editor, B can read the business and its members…
    expect(
      (await request(h.app).get(`/api/v1/businesses/${businessId}`).set(as(userB))).status,
    ).toBe(200);
    const members = await request(h.app)
      .get(`/api/v1/businesses/${businessId}/members`)
      .set(as(userB));
    expect(members.status).toBe(200);

    // …but cannot change settings, invite, or change roles.
    expectError(
      await request(h.app)
        .patch(`/api/v1/businesses/${businessId}`)
        .set(as(userB))
        .send({ name: 'Mine now' }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await request(h.app)
        .post(`/api/v1/businesses/${businessId}/invitations`)
        .set(as(userB))
        .send({ email: 'friend@example.com', role: 'viewer' }),
      403,
      'FORBIDDEN',
    );
    const aliceMember = (members.body as { data: { id: string; email: string }[] }).data.find(
      (m) => m.email === userA.email,
    );
    expectError(
      await request(h.app)
        .patch(`/api/v1/businesses/${businessId}/members/${aliceMember?.id ?? ''}`)
        .set(as(userB))
        .send({ role: 'viewer' }),
      403,
      'FORBIDDEN',
    );

    // B cannot see a business they do not belong to, on any route.
    for (const path of ['', '/members', '/invitations']) {
      const res = await request(h.app)
        .get(`/api/v1/businesses/${strangerBusinessId}${path}`)
        .set(as(userB));
      expectError(res, 404, 'NOT_FOUND');
      expect(JSON.stringify(res.body)).not.toContain('Stranger Things');
    }

    // A promotes B to Admin: B can now invite (but not an Owner).
    const bMember = (members.body as { data: { id: string; email: string }[] }).data.find(
      (m) => m.email === userB.email,
    );
    const promoted = await request(h.app)
      .patch(`/api/v1/businesses/${businessId}/members/${bMember?.id ?? ''}`)
      .set(as(userA))
      .send({ role: 'admin' });
    expect(promoted.body).toMatchObject({ role: 'admin' });
    expect(
      (
        await request(h.app)
          .post(`/api/v1/businesses/${businessId}/invitations`)
          .set(as(userB))
          .send({ email: `friend.${h.run}@example.com`, role: 'editor' })
      ).status,
    ).toBe(201);
    expectError(
      await request(h.app)
        .post(`/api/v1/businesses/${businessId}/invitations`)
        .set(as(userB))
        .send({ email: `boss.${h.run}@example.com`, role: 'owner' }),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
  });
});
