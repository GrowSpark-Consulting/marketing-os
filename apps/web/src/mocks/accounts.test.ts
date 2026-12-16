import { setupServer } from 'msw/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_BASE_URL } from '@/lib/api/client';
import { createEndpoints } from '@/lib/api/endpoints';
import { ApiRequestError, conflictReason, forbiddenReason } from '@/lib/api/errors';
import { accountHandlers } from './accounts';
import { resetMockDb, type MockDb } from './db';

const server = setupServer(...accountHandlers);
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

/** A token shaped like a Clerk session token (unsigned; the mocks read only iat and fva). */
function token(minutesSinceSignIn: number | null): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const claims = {
    sub: 'user_mock',
    iat: Math.floor(Date.now() / 1000),
    ...(minutesSinceSignIn === null ? {} : { fva: [minutesSinceSignIn, -1] }),
  };
  return `${encode({ alg: 'none' })}.${encode(claims)}.signature`;
}

/** The API as the web app calls it, signed in `minutesSinceSignIn` minutes ago. */
function api(minutesSinceSignIn: number | null = 30) {
  return createEndpoints(() => Promise.resolve(token(minutesSinceSignIn)));
}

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

describe('mock accounts API', () => {
  it('GET /me lists the businesses the user belongs to, with roles', async () => {
    const me = await api().getMe();
    expect(me.user.email).toBe('you@example.com');
    expect(me.businesses.map((b) => [b.name, b.role])).toEqual([
      ['Sunrise Dental', 'owner'],
      ['Green Leaf Café', 'admin'],
      ['Metro Fitness', 'viewer'],
    ]);
  });

  it('answers 401 in the error format without a Bearer token', async () => {
    const response = await fetch(`${API_BASE_URL}/api/v1/me`);
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string; requestId: string } };
    expect(body.error.code).toBe('UNAUTHENTICATED');
    expect(body.error.requestId).toBe(response.headers.get('X-Request-Id'));
  });

  it("answers 404 for another business's data and for a malformed ID", async () => {
    const other = businessNamed('Lotus Yoga Studio');
    expect((await failure(api().getBusiness(other))).code).toBe('NOT_FOUND');
    expect((await failure(api().listMembers(other))).code).toBe('NOT_FOUND');
    expect((await failure(api().getBusiness('not-a-uuid'))).code).toBe('NOT_FOUND');
  });

  it('paginates members by cursor', async () => {
    const dental = businessNamed('Sunrise Dental');
    const first = await api().listMembers(dental, { limit: 3 });
    expect(first.data).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();
    const second = await api().listMembers(dental, { limit: 3, cursor: first.nextCursor ?? '' });
    expect(second.data).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
  });

  it('checks roles: a Viewer cannot invite or change settings', async () => {
    const fitness = businessNamed('Metro Fitness');
    const invite = await failure(
      api().createInvitation(fitness, { email: 'a@example.com', role: 'viewer' }, 'key-1'),
    );
    expect([invite.status, forbiddenReason(invite)]).toEqual([403, 'role_not_allowed']);
    const update = await failure(api().updateBusiness(fitness, { name: 'Renamed' }));
    expect(forbiddenReason(update)).toBe('role_not_allowed');
  });

  it('checks roles: an Admin cannot change the Owner or grant Owner', async () => {
    const cafe = businessNamed('Green Leaf Café');
    const owner = db.memberships.find((m) => m.businessId === cafe && m.role === 'owner');
    const change = await failure(api().updateMember(cafe, owner?.id ?? '', { role: 'admin' }));
    expect(forbiddenReason(change)).toBe('role_not_allowed');
    const invite = await failure(
      api(1).createInvitation(cafe, { email: 'b@example.com', role: 'owner' }, 'key-2'),
    );
    expect(forbiddenReason(invite)).toBe('role_not_allowed');
  });

  it('asks for a recent sign-in before an ownership change (reauth_required)', async () => {
    const dental = businessNamed('Sunrise Dental');
    const stale = await failure(
      api(30).createInvitation(dental, { email: 'c@example.com', role: 'owner' }, 'key-3'),
    );
    expect(stale.status).toBe(403);
    expect(stale.details).toEqual({ reason: 'reauth_required', maxAgeMinutes: 10 });

    const fresh = await api(2).createInvitation(
      dental,
      { email: 'c@example.com', role: 'owner' },
      'key-4',
    );
    expect(fresh).toMatchObject({ email: 'c@example.com', role: 'owner', status: 'pending' });
  });

  it('keeps at least one Owner (last_owner)', async () => {
    const dental = businessNamed('Sunrise Dental');
    const me = db.memberships.find((m) => m.businessId === dental && m.userId === db.currentUserId);
    const error = await failure(api(1).updateMember(dental, me?.id ?? '', { role: 'admin' }));
    expect([error.status, conflictReason(error)]).toEqual([409, 'last_owner']);
  });

  it('refuses duplicate invitations and invitations for members', async () => {
    const dental = businessNamed('Sunrise Dental');
    const pending = await failure(
      api().createInvitation(dental, { email: 'new.hire@example.com', role: 'editor' }, 'k5'),
    );
    expect(conflictReason(pending)).toBe('invitation_pending');
    const member = await failure(
      api().createInvitation(dental, { email: 'priya@example.com', role: 'editor' }, 'k6'),
    );
    expect(conflictReason(member)).toBe('already_member');
  });

  it('replays the first response for a repeated Idempotency-Key', async () => {
    const dental = businessNamed('Sunrise Dental');
    const body = { email: 'd@example.com', role: 'editor' } as const;
    const first = await api().createInvitation(dental, body, 'same-key');
    const again = await api().createInvitation(dental, body, 'same-key');
    expect(again.id).toBe(first.id);
    expect(db.invitations.filter((i) => i.email === 'd@example.com')).toHaveLength(1);
  });

  it('removes a member (soft delete) and stops listing them', async () => {
    const dental = businessNamed('Sunrise Dental');
    const editor = db.memberships.find((m) => m.businessId === dental && m.role === 'editor');
    await api().removeMember(dental, editor?.id ?? '');
    const members = await api().listMembers(dental);
    expect(members.data.map((m) => m.role)).not.toContain('editor');
    expect(editor?.status).toBe('removed');
  });

  it('accepts an invitation once, for the invited email only', async () => {
    const yoga = businessNamed('Lotus Yoga Studio');
    const mine = db.invitations.find((i) => i.businessId === yoga);
    const tokenOf = (i: typeof mine) => `${i?.id ?? ''}.${i?.secret ?? ''}`;

    const joined = await api().acceptInvitation({ token: tokenOf(mine) }, 'accept-1');
    expect(joined).toMatchObject({ id: yoga, name: 'Lotus Yoga Studio', role: 'editor' });
    expect((await api().getMe()).businesses.map((b) => b.id)).toContain(yoga);

    const used = await failure(api().acceptInvitation({ token: tokenOf(mine) }, 'accept-2'));
    expect(conflictReason(used)).toBe('invitation_used');

    const dental = businessNamed('Sunrise Dental');
    const someoneElses = db.invitations.find((i) => i.businessId === dental);
    const mismatch = await failure(
      api().acceptInvitation({ token: tokenOf(someoneElses) }, 'accept-3'),
    );
    expect(forbiddenReason(mismatch)).toBe('email_mismatch');
  });

  it('answers 404 for a wrong invitation secret', async () => {
    const invitation = db.invitations[0];
    const wrong = `${invitation?.id ?? ''}.${'A'.repeat(43)}`;
    expect((await failure(api().acceptInvitation({ token: wrong }, 'k7'))).code).toBe('NOT_FOUND');
  });

  it('validates input with the contract schema (400 VALIDATION_ERROR)', async () => {
    const error = await failure(api().createBusiness({ name: '   ' }, 'k8'));
    expect(error.status).toBe(400);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.details).toMatchObject({ issues: [{ path: 'name' }] });
  });

  it('creates a business with the API defaults, owned by the user', async () => {
    const created = await api().createBusiness({ name: 'Café Nūr' }, 'k9');
    expect(created).toMatchObject({
      name: 'Café Nūr',
      role: 'owner',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      locale: 'en-IN',
    });
    expect(created.slug).toMatch(/^cafe-nur-[a-z2-9]{6}$/);
  });
});
