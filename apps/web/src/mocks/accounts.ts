/**
 * Mock handlers for the accounts routes (packages/contracts/src/shared/accounts.ts): /me, businesses,
 * members and invitations. They follow the real API's checks in the same order (apps/api routes and
 * services/membership-rules.ts): sign-in → 401, not a member → 404, role → 403 role_not_allowed,
 * input → 400, then the business rules (403 reauth_required / email_mismatch, 409 reasons).
 *
 * Sign-in: any Bearer token is accepted and the user is always the seeded "you" (the signature is
 * not checked). The token's `fva` claim is read, as the API does, for the recent-sign-in check, so
 * Clerk's re-verification flow works against the mocks too.
 */
import {
  acceptInvitationRequestSchema,
  acceptInvitationResponseSchema,
  businessSchema,
  createBusinessRequestSchema,
  createInvitationRequestSchema,
  hasPermission,
  invitationListSchema,
  invitationSchema,
  listInvitationsQuerySchema,
  listMembersQuerySchema,
  memberListSchema,
  memberSchema,
  meResponseSchema,
  roleRank,
  updateBusinessRequestSchema,
  updateMemberRequestSchema,
  type BusinessResponse,
  type InvitationResponse,
  type InvitationStatus,
  type Member,
  type Permission,
  type Role,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import {
  getMockDb,
  INVITATION_LIFETIME_MS,
  invitationLink,
  makeSlug,
  newSecret,
  saveMockDb,
  uuidv7,
  type MockBusiness,
  type MockDb,
  type MockInvitation,
  type MockMembership,
} from './db';
import {
  conflict,
  forbidden,
  handle,
  noContent,
  notFound,
  ok,
  parseInput,
  readBody,
  unauthenticated,
  replayResponse,
} from './respond';

const API = `${API_BASE_URL}/api/v1`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Minutes, as RECENT_LOGIN_MINUTES in apps/api/src/auth/require-recent-login.ts. */
const RECENT_LOGIN_MINUTES = 10;

// ---- Sign-in ---------------------------------------------------------------------------------------

export type Auth = { userId: string; lastSignInAt: number | null };

/** Decodes (does not verify) the JWT payload, for `iat` and `fva`. */
function claimsOf(token: string): { iat?: unknown; fva?: unknown } {
  const payload = token.split('.')[1];
  if (payload === undefined) return {};
  try {
    const json = atob(payload.replaceAll('-', '+').replaceAll('_', '/'));
    const claims: unknown = JSON.parse(json);
    return typeof claims === 'object' && claims !== null ? claims : {};
  } catch {
    return {};
  }
}

/** The most recent factor verification, as lastVerifiedAt in packages/core/src/sign-in/clerk.ts. */
function lastSignInAt(token: string): number | null {
  const { iat, fva } = claimsOf(token);
  if (typeof iat !== 'number' || !Array.isArray(fva)) return null;
  const ages = fva.filter(
    (age): age is number => typeof age === 'number' && Number.isFinite(age) && age >= 0,
  );
  return ages.length === 0 ? null : iat * 1000 - Math.min(...ages) * 60_000;
}

export function authenticate(request: Request, db: MockDb): Auth {
  const header = request.headers.get('Authorization') ?? '';
  const token = /^Bearer (\S+)$/.exec(header)?.[1];
  if (token === undefined) throw unauthenticated();
  return { userId: db.currentUserId, lastSignInAt: lastSignInAt(token) };
}

function assertRecentLogin(auth: Auth): void {
  const now = Date.now();
  const fresh =
    auth.lastSignInAt !== null &&
    now - auth.lastSignInAt <= RECENT_LOGIN_MINUTES * 60_000 &&
    auth.lastSignInAt <= now + 60_000;
  if (!fresh) {
    throw forbidden('Please sign in again to continue.', 'reauth_required', {
      maxAgeMinutes: RECENT_LOGIN_MINUTES,
    });
  }
}

// ---- Business context and permissions --------------------------------------------------------------

type BusinessContext = { business: MockBusiness; role: Role };

/** The business and the user's role in it; 404 for anything else (CLAUDE.md rule 4). */
export function requireBusiness(db: MockDb, auth: Auth, businessId: string): BusinessContext {
  if (!UUID.test(businessId)) throw notFound();
  const business = db.businesses.find((b) => b.id === businessId);
  const membership = db.memberships.find(
    (m) => m.businessId === businessId && m.userId === auth.userId && m.status === 'active',
  );
  if (business === undefined || membership === undefined) throw notFound();
  return { business, role: membership.role };
}

export function requirePermission(role: Role, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw forbidden('Your role does not allow this.', 'role_not_allowed');
  }
}

function assertCanGrant(actor: Role, role: Role): void {
  if (roleRank(role) > roleRank(actor)) {
    throw forbidden('You cannot give a role higher than your own.', 'role_not_allowed');
  }
}

function assertCanManage(actor: Role, target: Role): void {
  if (roleRank(target) > roleRank(actor)) {
    throw forbidden(
      'You cannot change or remove a member with a higher role than yours.',
      'role_not_allowed',
    );
  }
}

function isOwnershipChange(target: Role, next: Role | undefined): boolean {
  return target === 'owner' || next === 'owner';
}

function assertNotLastOwner(db: MockDb, member: MockMembership): void {
  if (member.role !== 'owner') return;
  const others = db.memberships.filter(
    (m) =>
      m.businessId === member.businessId &&
      m.role === 'owner' &&
      m.status === 'active' &&
      m.id !== member.id,
  );
  if (others.length === 0) throw conflict('last_owner', 'A business must keep at least one Owner.');
}

// ---- Idempotency-Key -------------------------------------------------------------------------------

/**
 * A create or send repeated with the same Idempotency-Key gets the first response again instead of
 * a second record (API conventions in CLAUDE.md).
 */
export async function idempotent(
  request: Request,
  auth: Auth,
  db: MockDb,
  run: () => Response,
): Promise<Response> {
  const key = request.headers.get('Idempotency-Key');
  if (key === null) return run();
  const slot = `${auth.userId} ${request.method} ${new URL(request.url).pathname} ${key}`;
  const replay = db.replays[slot];
  if (replay !== undefined) {
    return replayResponse(replay);
  }
  const response = run();
  if (response.ok && response.status !== 204) {
    db.replays[slot] = { status: response.status, body: await response.clone().json() };
    saveMockDb();
  }
  return response;
}

// ---- Mappers ---------------------------------------------------------------------------------------

function toBusiness(business: MockBusiness, role: Role): BusinessResponse {
  return { ...business, role };
}

function toMember(db: MockDb, membership: MockMembership): Member {
  const user = db.users.find((u) => u.id === membership.userId);
  return {
    id: membership.id,
    userId: membership.userId,
    email: user?.email ?? '',
    name: user?.name ?? null,
    role: membership.role,
    joinedAt: membership.joinedAt,
  };
}

function statusOf(invitation: MockInvitation, now: number): InvitationStatus {
  if (invitation.acceptedAt !== null) return 'accepted';
  if (invitation.revokedAt !== null) return 'revoked';
  return Date.parse(invitation.expiresAt) <= now ? 'expired' : 'pending';
}

function toInvitation(invitation: MockInvitation, now: number): InvitationResponse {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    status: statusOf(invitation, now),
    expiresAt: invitation.expiresAt,
    acceptedAt: invitation.acceptedAt,
    revokedAt: invitation.revokedAt,
    invitedByUserId: invitation.invitedByUserId,
    createdAt: invitation.createdAt,
  };
}

/** One page of `rows` (sorted by ID) after `cursor`, as the API's cursor pagination. */
function page<T extends { id: string }>(rows: T[], cursor: string | undefined, limit: number) {
  const sorted = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const after = cursor === undefined ? sorted : sorted.filter((row) => row.id > cursor);
  const items = after.slice(0, limit);
  return { items, nextCursor: after.length > limit ? (items.at(-1)?.id ?? null) : null };
}

function queryOf(request: Request): Record<string, string> {
  return Object.fromEntries(new URL(request.url).searchParams);
}

/** The API's local email sender logs the message; the mock logs the link the same way. */
function logInvitationEmail(invitation: MockInvitation, businessName: string): void {
  const origin = typeof window === 'undefined' ? 'http://localhost:3000' : window.location.origin;
  console.info(
    `[mock email] Invitation to ${businessName} for ${invitation.email} (${invitation.role}): ${invitationLink(invitation, origin)}`,
  );
}

// ---- Handlers --------------------------------------------------------------------------------------

type BusinessParams = { businessId: string };
type MemberParams = BusinessParams & { memberId: string };
type InvitationParams = BusinessParams & { invitationId: string };

export const accountHandlers = [
  http.get(`${API}/me`, ({ request }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const user = db.users.find((u) => u.id === auth.userId);
      if (user === undefined) throw unauthenticated();
      const businesses = db.memberships
        .filter((m) => m.userId === auth.userId && m.status === 'active')
        .flatMap((m) => {
          const b = db.businesses.find((business) => business.id === m.businessId);
          return b ? [{ id: b.id, name: b.name, slug: b.slug, role: m.role }] : [];
        });
      return ok(meResponseSchema, { user, businesses });
    }),
  ),

  http.post(`${API}/businesses`, ({ request }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const input = parseInput(createBusinessRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const now = new Date().toISOString();
        const business: MockBusiness = {
          id: uuidv7(),
          name: input.name,
          slug: makeSlug(input.name),
          timezone: input.timezone ?? 'Asia/Kolkata',
          currency: input.currency ?? 'INR',
          locale: input.locale ?? 'en-IN',
          country: input.country ?? 'IN',
          status: 'active',
          autonomyLevel: 'assist',
          createdAt: now,
          updatedAt: now,
        };
        db.businesses.push(business);
        db.memberships.push({
          id: uuidv7(),
          businessId: business.id,
          userId: auth.userId,
          role: 'owner',
          status: 'active',
          joinedAt: now,
        });
        saveMockDb();
        return ok(businessSchema, toBusiness(business, 'owner'), 201);
      });
    }),
  ),

  http.get<BusinessParams>(`${API}/businesses/:businessId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      return ok(businessSchema, toBusiness(business, role));
    }),
  ),

  http.patch<BusinessParams>(`${API}/businesses/:businessId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      requirePermission(role, 'business.settings');
      const input = parseInput(updateBusinessRequestSchema, await readBody(request));
      if (input.name !== undefined) business.name = input.name;
      if (input.timezone !== undefined) business.timezone = input.timezone;
      if (input.currency !== undefined) business.currency = input.currency;
      if (input.locale !== undefined) business.locale = input.locale;
      business.updatedAt = new Date().toISOString();
      saveMockDb();
      return ok(businessSchema, toBusiness(business, role));
    }),
  ),

  http.get<BusinessParams>(`${API}/businesses/:businessId/members`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      requirePermission(role, 'business.read');
      const query = parseInput(listMembersQuerySchema, queryOf(request));
      const active = db.memberships.filter(
        (m) => m.businessId === business.id && m.status === 'active',
      );
      const { items, nextCursor } = page(active, query.cursor, query.limit);
      return ok(memberListSchema, { data: items.map((m) => toMember(db, m)), nextCursor });
    }),
  ),

  http.patch<MemberParams>(
    `${API}/businesses/:businessId/members/:memberId`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const db = getMockDb();
        const auth = authenticate(request, db);
        const { business, role: actor } = requireBusiness(db, auth, params.businessId);
        requirePermission(actor, 'members.manage');
        const { role: next } = parseInput(updateMemberRequestSchema, await readBody(request));
        const member = db.memberships.find(
          (m) => m.id === params.memberId && m.businessId === business.id && m.status === 'active',
        );
        if (member === undefined) throw notFound();
        assertCanManage(actor, member.role);
        assertCanGrant(actor, next);
        if (member.role !== next) {
          if (isOwnershipChange(member.role, next)) assertRecentLogin(auth);
          assertNotLastOwner(db, member);
          member.role = next;
          saveMockDb();
        }
        return ok(memberSchema, toMember(db, member));
      }),
  ),

  http.delete<MemberParams>(
    `${API}/businesses/:businessId/members/:memberId`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const db = getMockDb();
        const auth = authenticate(request, db);
        const { business, role: actor } = requireBusiness(db, auth, params.businessId);
        requirePermission(actor, 'members.manage');
        const member = db.memberships.find(
          (m) => m.id === params.memberId && m.businessId === business.id && m.status === 'active',
        );
        if (member === undefined) throw notFound();
        assertCanManage(actor, member.role);
        if (isOwnershipChange(member.role, undefined)) assertRecentLogin(auth);
        assertNotLastOwner(db, member);
        member.status = 'removed';
        saveMockDb();
        return noContent();
      }),
  ),

  http.post<BusinessParams>(`${API}/businesses/:businessId/invitations`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role: actor } = requireBusiness(db, auth, params.businessId);
      requirePermission(actor, 'members.manage');
      const input = parseInput(createInvitationRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        assertCanGrant(actor, input.role);
        if (input.role === 'owner') assertRecentLogin(auth);
        const now = Date.now();
        const isMember = db.memberships.some(
          (m) =>
            m.businessId === business.id &&
            m.status === 'active' &&
            db.users.find((u) => u.id === m.userId)?.email === input.email,
        );
        if (isMember) {
          throw conflict('already_member', 'This person is already a member of the business.');
        }
        const pending = db.invitations.some(
          (i) =>
            i.businessId === business.id &&
            i.email === input.email &&
            statusOf(i, now) === 'pending',
        );
        if (pending) {
          throw conflict(
            'invitation_pending',
            'This email already has a pending invitation. Cancel it to send a new one.',
          );
        }
        const invitation: MockInvitation = {
          id: uuidv7(now),
          businessId: business.id,
          email: input.email,
          role: input.role,
          secret: newSecret(),
          expiresAt: new Date(now + INVITATION_LIFETIME_MS).toISOString(),
          acceptedAt: null,
          revokedAt: null,
          invitedByUserId: auth.userId,
          createdAt: new Date(now).toISOString(),
        };
        db.invitations.push(invitation);
        saveMockDb();
        logInvitationEmail(invitation, business.name);
        return ok(invitationSchema, toInvitation(invitation, now), 201);
      });
    }),
  ),

  http.get<BusinessParams>(`${API}/businesses/:businessId/invitations`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      requirePermission(role, 'business.read');
      const query = parseInput(listInvitationsQuerySchema, queryOf(request));
      const now = Date.now();
      const rows = db.invitations.filter(
        (i) =>
          i.businessId === business.id &&
          (query.status === undefined || statusOf(i, now) === query.status),
      );
      const { items, nextCursor } = page(rows, query.cursor, query.limit);
      return ok(invitationListSchema, {
        data: items.map((i) => toInvitation(i, now)),
        nextCursor,
      });
    }),
  ),

  http.delete<InvitationParams>(
    `${API}/businesses/:businessId/invitations/:invitationId`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const db = getMockDb();
        const auth = authenticate(request, db);
        const { business, role: actor } = requireBusiness(db, auth, params.businessId);
        requirePermission(actor, 'members.manage');
        const invitation = db.invitations.find(
          (i) => i.id === params.invitationId && i.businessId === business.id,
        );
        if (invitation === undefined) throw notFound();
        // An Admin cannot cancel an invitation that would create an Owner.
        assertCanGrant(actor, invitation.role);
        if (invitation.acceptedAt !== null) {
          throw conflict('invitation_used', 'This invitation has already been accepted.');
        }
        if (invitation.revokedAt === null) {
          invitation.revokedAt = new Date().toISOString();
          saveMockDb();
        }
        return noContent();
      }),
  ),

  http.post(`${API}/invitations/accept`, ({ request }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { token } = parseInput(acceptInvitationRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const [invitationId, secret] = token.split('.');
        const invitation = db.invitations.find((i) => i.id === invitationId && i.secret === secret);
        // A wrong secret looks exactly like an unknown invitation.
        if (invitation === undefined) throw notFound('Invitation not found.');
        const now = Date.now();
        if (invitation.acceptedAt !== null) {
          throw conflict('invitation_used', 'This invitation has already been used.');
        }
        if (invitation.revokedAt !== null) {
          throw conflict('invitation_revoked', 'This invitation has been cancelled.');
        }
        if (Date.parse(invitation.expiresAt) <= now) {
          throw conflict('invitation_expired', 'This invitation has expired. Ask for a new one.');
        }
        const user = db.users.find((u) => u.id === auth.userId);
        if (user === undefined) throw unauthenticated();
        if (invitation.email !== user.email) {
          throw forbidden(
            'This invitation was sent to a different email address.',
            'email_mismatch',
          );
        }
        const business = db.businesses.find((b) => b.id === invitation.businessId);
        if (business === undefined) throw notFound('Invitation not found.');
        const existing = db.memberships.find(
          (m) => m.businessId === business.id && m.userId === user.id,
        );
        if (existing?.status === 'active') {
          throw conflict('already_member', 'You are already a member of this business.');
        }
        invitation.acceptedAt = new Date(now).toISOString();
        if (existing === undefined) {
          db.memberships.push({
            id: uuidv7(now),
            businessId: business.id,
            userId: user.id,
            role: invitation.role,
            status: 'active',
            joinedAt: new Date(now).toISOString(),
          });
        } else {
          existing.status = 'active';
          existing.role = invitation.role;
        }
        saveMockDb();
        return ok(acceptInvitationResponseSchema, {
          id: business.id,
          name: business.name,
          slug: business.slug,
          role: invitation.role,
        });
      });
    }),
  ),
];
