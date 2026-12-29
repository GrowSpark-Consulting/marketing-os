/**
 * Invitations (Week 1 plan day 3):
 *   POST   /businesses/{businessId}/invitations                 (members.manage, rate-limited)
 *   GET    /businesses/{businessId}/invitations                 (any member)
 *   DELETE /businesses/{businessId}/invitations/{invitationId}  (members.manage)
 *   POST   /invitations/accept                                  (any signed-in user, rate-limited)
 *
 * The token (`<id>.<32 random bytes>`) is only in the email; the database keeps SHA-256 of the
 * secret. Valid 7 days, single use, and the signed-in verified email must equal the invited email.
 *
 * Day 5 (D14): creating an invitation writes an outbox row in the same transaction; the worker's
 * email.invitation job mints the token when it sends the email (packages/queue,
 * jobs/invitation-email.ts). Until then the stored hash belongs to a secret nobody knows.
 * The link puts the token in the URL fragment (`#token=`), which browsers never send to a server,
 * so it does not end up in access logs or Referer headers.
 */
import {
  acceptInvitationRequestSchema,
  acceptInvitationResponseSchema,
  createInvitationRequestSchema,
  invitationListSchema,
  invitationSchema,
  listInvitationsQuerySchema,
  type InvitationStatus,
} from '@marketing-os/contracts';
import {
  ConflictError,
  ForbiddenError,
  getContext,
  INVITATION_LIFETIME_MS,
  invitationSecretMatches,
  newInvitationSecret,
  NotFoundError,
  parseInvitationToken,
  recordActivity,
} from '@marketing-os/core';
import { runSerializable } from '@marketing-os/db';
import type { Request, RequestHandler } from 'express';
import { authOf } from '../auth/auth-state.js';
import { currentRole } from '../auth/require-business.js';
import { assertRecentLogin } from '../auth/require-recent-login.js';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import { enqueueInTransaction, invitationEmailJob } from '@marketing-os/queue';
import { assertCanGrant } from '../services/membership-rules.js';
import { toInvitationResponse } from './mappers.js';
import type { RouteDependencies } from './deps.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function conflict(reason: string, message: string): ConflictError {
  return new ConflictError(message, { details: { reason } });
}

/** Prisma filter for each status (same rules as mappers.invitationStatus). */
function statusFilter(status: InvitationStatus | undefined, now: Date) {
  switch (status) {
    case undefined:
      return {};
    case 'accepted':
      return { acceptedAt: { not: null } };
    case 'revoked':
      return { acceptedAt: null, revokedAt: { not: null } };
    case 'expired':
      return { acceptedAt: null, revokedAt: null, expiresAt: { lte: now } };
    case 'pending':
      return { acceptedAt: null, revokedAt: null, expiresAt: { gt: now } };
  }
}

export function createInvitationHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(createInvitationRequestSchema, req.body);
    const actor = currentRole();
    assertCanGrant(actor, input.role);
    // Inviting someone as Owner hands out ownership: recent sign-in (rule 12).
    if (input.role === 'owner') assertRecentLogin(req);

    const inviter = authOf(req);
    const ctx = getContext();
    const now = deps.now();
    // Placeholder: the secret is thrown away, so no token works until the email job mints one.
    const { tokenHash } = newInvitationSecret();

    const invitation = await runSerializable(ctx.db, async (tx) => {
      const business = await tx.business.findFirst({
        where: { deletedAt: null },
        select: { id: true },
      });
      if (business === null) throw new NotFoundError();
      const member = await tx.membership.findFirst({
        where: { status: 'active', user: { email: input.email } },
        select: { id: true },
      });
      if (member !== null) {
        throw conflict('already_member', 'This person is already a member of the business.');
      }
      const pending = await tx.invitation.findFirst({
        where: { email: input.email, ...statusFilter('pending', now) },
        select: { id: true },
      });
      if (pending !== null) {
        throw conflict(
          'invitation_pending',
          'This email already has a pending invitation. Cancel it to send a new one.',
        );
      }
      const created = await tx.invitation.create({
        data: {
          businessId: ctx.requireBusinessId(),
          email: input.email,
          role: input.role,
          tokenHash,
          expiresAt: new Date(now.getTime() + INVITATION_LIFETIME_MS),
          invitedByUserId: inviter.userId,
        },
      });
      // Same transaction: no invitation without its email job, no email for a rolled-back invitation.
      await enqueueInTransaction(tx, invitationEmailJob, {
        businessId: ctx.requireBusinessId(),
        correlationId: ctx.correlationId,
        userId: inviter.userId,
        invitationId: created.id,
      });
      await recordActivity(
        'member.invited',
        { type: 'invitation', id: created.id },
        null,
        { email: created.email, role: created.role },
        tx,
      );
      return created;
    });

    sendJson(res, invitationSchema, toInvitationResponse(invitation, now), 201);
  };
}

export function listInvitationsHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const query = parseInput(listInvitationsQuerySchema, req.query);
    const now = deps.now();
    const rows = await getContext().db.invitation.findMany({
      where: {
        ...statusFilter(query.status, now),
        ...(query.cursor === undefined ? {} : { id: { gt: query.cursor } }),
      },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    sendJson(res, invitationListSchema, {
      data: page.map((row) => toInvitationResponse(row, now)),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    });
  };
}

type InvitationParams = { businessId: string; invitationId: string };

export function revokeInvitationHandler(deps: RouteDependencies): RequestHandler<InvitationParams> {
  return async (req: Request<InvitationParams>, res) => {
    const { invitationId } = req.params;
    if (!UUID.test(invitationId)) throw new NotFoundError();
    const actor = currentRole();
    await runSerializable(getContext().db, async (tx) => {
      const invitation = await tx.invitation.findFirst({ where: { id: invitationId } });
      if (invitation === null) throw new NotFoundError();
      // An Admin cannot cancel an invitation that would create an Owner.
      assertCanGrant(actor, invitation.role);
      if (invitation.acceptedAt !== null) {
        throw conflict('invitation_used', 'This invitation has already been accepted.');
      }
      if (invitation.revokedAt !== null) return; // Already cancelled: same result.
      await tx.invitation.update({
        where: { id: invitation.id },
        data: { revokedAt: deps.now() },
      });
      await recordActivity(
        'invitation.revoked',
        { type: 'invitation', id: invitation.id },
        null,
        { email: invitation.email, role: invitation.role },
        tx,
      );
    });
    sendNoContent(res);
  };
}

export function acceptInvitationHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const { token } = parseInput(acceptInvitationRequestSchema, req.body);
    const { invitationId, secret } = parseInvitationToken(token);
    const user = authOf(req);
    const notFound = () => new NotFoundError('Invitation not found.');

    const businessId = await deps.identity.findInvitationBusinessId(invitationId);
    if (businessId === null) throw notFound();
    // The user is not a member yet: the context gets the business (for the tenant client), no role.
    const ctx = getContext();
    ctx.setBusiness({ businessId });
    const now = deps.now();

    const joined = await runSerializable(ctx.db, async (tx) => {
      const invitation = await tx.invitation.findFirst({ where: { id: invitationId } });
      // A wrong secret looks exactly like an unknown invitation.
      if (invitation === null || !invitationSecretMatches(secret, invitation.tokenHash)) {
        throw notFound();
      }
      if (invitation.acceptedAt !== null) {
        throw conflict('invitation_used', 'This invitation has already been used.');
      }
      if (invitation.revokedAt !== null) {
        throw conflict('invitation_revoked', 'This invitation has been cancelled.');
      }
      if (invitation.expiresAt.getTime() <= now.getTime()) {
        throw conflict('invitation_expired', 'This invitation has expired. Ask for a new one.');
      }
      if (invitation.email !== user.email) {
        throw new ForbiddenError('This invitation was sent to a different email address.', {
          details: { reason: 'email_mismatch' },
        });
      }
      const business = await tx.business.findFirst({
        // Nobody joins a business that is being deleted (D36); after a cancel the invitation works again.
        where: { deletedAt: null, deletionDueAt: null },
        select: { id: true, name: true, slug: true },
      });
      if (business === null) throw notFound();

      const existing = await tx.membership.findFirst({ where: { userId: user.userId } });
      if (existing?.status === 'active') {
        throw conflict('already_member', 'You are already a member of this business.');
      }
      const used = await tx.invitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
        data: { acceptedAt: now, acceptedByUserId: user.userId },
      });
      if (used.count !== 1) {
        throw conflict('invitation_used', 'This invitation has already been used.');
      }
      const membership =
        existing === null
          ? await tx.membership.create({
              data: {
                businessId: ctx.requireBusinessId(),
                userId: user.userId,
                role: invitation.role,
              },
              select: { id: true },
            })
          : await tx.membership.update({
              where: { id: existing.id },
              data: { status: 'active', role: invitation.role, removedAt: null },
              select: { id: true },
            });
      await recordActivity(
        'invitation.accepted',
        { type: 'invitation', id: invitation.id },
        null,
        { membershipId: membership.id, role: invitation.role, rejoined: existing !== null },
        tx,
      );
      return { id: business.id, name: business.name, slug: business.slug, role: invitation.role };
    });

    sendJson(res, acceptInvitationResponseSchema, joined);
  };
}
