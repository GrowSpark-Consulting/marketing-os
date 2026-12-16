/**
 * The invitation email (Week 1 plan day 3, sent through the outbox from day 5; D14).
 *
 * The API writes the invitation and an outbox row in one transaction; the row holds only the
 * invitation ID. This job, in the business's context:
 * 1. loads the invitation; if it was accepted, cancelled or has expired, nothing is sent;
 * 2. mints a NEW token (32 random bytes) and stores only its SHA-256 hash on the invitation;
 * 3. sends the email with the link `<web app>/invitations/accept#token=<id>.<secret>`.
 *
 * So the token exists only in the email: never in the database, the outbox, Redis or a log outside a
 * local machine. A retry (the email provider failed) mints a fresh token; the link of an email that
 * was never delivered simply never works. The job ID is deterministic, so one invitation is emailed
 * once even if its outbox row is queued twice.
 */
import type { Role } from '@marketing-os/contracts';
import { invitationToken, newInvitationSecret, type EmailSender } from '@marketing-os/core';
import { runSerializable } from '@marketing-os/db';
import { z } from 'zod';
import { defineJob } from '../define-job.js';
import { jobPayloadBaseSchema, jobType } from '../job-type.js';

export const invitationEmailJob = jobType({
  name: 'email.invitation',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ invitationId: z.uuid() }),
  jobId: (payload) => `email-invitation-${payload.invitationId}`,
});

const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
};

export interface InvitationEmailDependencies {
  email: EmailSender;
  /** Base URL of the web app, without a trailing slash. */
  webAppUrl: string;
  now?: () => Date;
}

export type InvitationEmailResult = { sent: true } | { sent: false; reason: 'not_pending' };

export function invitationEmailHandler(deps: InvitationEmailDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    invitationEmailJob,
    async ({ payload, ctx, logger }): Promise<InvitationEmailResult> => {
      const at = now();
      const message = await runSerializable(ctx.db, async (tx) => {
        const invitation = await tx.invitation.findFirst({
          where: {
            id: payload.invitationId,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: at },
          },
        });
        if (invitation === null) return null;
        const business = await tx.business.findFirst({
          where: { deletedAt: null },
          select: { name: true },
        });
        if (business === null) return null;
        const inviter = await tx.membership.findFirst({
          where: { userId: invitation.invitedByUserId },
          select: { user: { select: { name: true, email: true } } },
        });
        const { secret, tokenHash } = newInvitationSecret();
        const updated = await tx.invitation.updateMany({
          where: { id: invitation.id, acceptedAt: null, revokedAt: null },
          data: { tokenHash },
        });
        if (updated.count !== 1) return null;
        const from = inviter?.user.name ?? inviter?.user.email ?? 'A team member';
        const link = `${deps.webAppUrl}/invitations/accept#token=${invitationToken(invitation.id, secret)}`;
        return {
          to: invitation.email,
          subject: `You are invited to ${business.name} on Marketing OS`,
          text:
            `${from} invited you to join ${business.name} on Marketing OS as ` +
            `${ROLE_LABELS[invitation.role]}.\n\nAccept the invitation (valid until ` +
            `${invitation.expiresAt.toISOString().slice(0, 10)}, sign in with ` +
            `${invitation.email}):\n${link}\n`,
        };
      });
      if (message === null) {
        logger.info(
          { invitationId: payload.invitationId },
          'invitation no longer pending; no email',
        );
        return { sent: false, reason: 'not_pending' };
      }
      await deps.email.send(message);
      logger.info({ invitationId: payload.invitationId }, 'invitation email sent');
      return { sent: true };
    },
  );
}
