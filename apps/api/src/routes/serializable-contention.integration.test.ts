/**
 * Serializable transactions under contention across businesses (day 10).
 *
 * Accepting an invitation runs in a serializable transaction (packages/db runSerializable). On a
 * small table PostgreSQL reads with sequential scans, so the transaction's read locks cover the
 * whole table and a write in another business looks like a conflict (a false positive). Test files
 * set up at the same moment then lost all three immediate attempts and answered 409
 * `concurrent_change` (CI, PR #40). This test starts many accepts in different businesses at once:
 * every one must succeed.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness, type TestUser } from '../test/accounts-harness.js';

// Below the accept route's own limit per IP (every request here comes from one IP). With the
// backoff, 32 at once also had no conflict; only that rate limit answered.
const BUSINESSES = 16;

let h: Harness;
const pending: { member: TestUser; token: string }[] = [];

beforeAll(async () => {
  h = createHarness();
  for (let index = 0; index < BUSINESSES; index += 1) {
    const owner = h.user(`owner${String(index)}`);
    const member = h.user(`member${String(index)}`);
    const business = await h.createBusiness(owner);
    const invite = await request(h.app)
      .post(`/api/v1/businesses/${business.id}/invitations`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ email: member.email, role: 'editor' });
    expect(invite.status, JSON.stringify(invite.body)).toBe(201);
    pending.push({ member, token: await h.invitationTokenFor(member.email) });
  }
});

afterAll(async () => {
  await h.close();
});

describe('serializable transactions across businesses', () => {
  it('accepts many invitations in different businesses at the same moment without a 409', async () => {
    const results = await Promise.all(
      pending.map(({ member, token }) =>
        request(h.app)
          .post('/api/v1/invitations/accept')
          .set('Authorization', `Bearer ${member.token}`)
          .send({ token }),
      ),
    );
    const failed = results.filter((res) => res.status !== 200).map((res) => res.body as unknown);
    expect(failed).toEqual([]);
  });
});
