/**
 * Email alerts (Week 1 plan days 4 and 6; V1 plan 9.7): short emails that only link into the app.
 * Nothing can be approved, rejected or changed by email or by replying.
 *
 * - `vault_changed` (always on): a connected-account token was added, replaced or revoked. Sent to
 *   every active Owner. `entityId` is the activity entry of the change.
 * - `approvals_pending` (business setting `notifications.email_alerts`, default on): "N items need
 *   your approval", sent to active Owners and Admins. `entityId` is the approval that triggered it.
 *
 * The payload holds IDs only (CLAUDE.md rule 8); the job reads the facts in the business's context.
 * The job ID is deterministic, so one alert is sent once per triggering entry.
 */
import type { Role } from '@marketing-os/contracts';
import type { EmailSender, ExecutionContext } from '@marketing-os/core';
import { defineJob, jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';

export const EMAIL_ALERTS = ['vault_changed'] as const;
export type EmailAlert = (typeof EMAIL_ALERTS)[number];

export const emailAlertJob = jobType({
  name: 'email.alert',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ alert: z.enum(EMAIL_ALERTS), entityId: z.uuid() }),
  jobId: (payload) => `email-alert-${payload.alert}-${payload.entityId}`,
});

/** Business setting: `false` turns the optional approval emails off (vault alerts stay on). */
export const EMAIL_ALERTS_SETTING = 'notifications.email_alerts';

const SECRET_ACTIONS: Readonly<Record<string, string>> = {
  'secret.created': 'was connected',
  'secret.replaced': 'was reconnected (its token was replaced)',
  'secret.revoked': 'was disconnected',
};

const RECIPIENTS: Readonly<Record<EmailAlert, readonly Role[]>> = {
  vault_changed: ['owner'],
};

export interface EmailAlertDependencies {
  email: EmailSender;
  /** Base URL of the web app, without a trailing slash. */
  webAppUrl: string;
}

export type EmailAlertResult =
  { sent: number } | { sent: 0; reason: 'nothing_to_send' | 'turned_off' };

const metadataSchema = z.object({ kind: z.string(), provider: z.string() }).loose();

interface AlertMessage {
  subject: string;
  text: string;
}

/** The email for a vault change, from its activity entry; null if there is nothing to say. */
async function vaultChangedMessage(
  ctx: ExecutionContext,
  entityId: string,
  businessName: string,
  appLink: (path: string) => string,
): Promise<AlertMessage | null> {
  const entry = await ctx.db.activityLog.findFirst({ where: { id: entityId } });
  const what = entry === null ? undefined : SECRET_ACTIONS[entry.action];
  const meta = metadataSchema.safeParse(entry?.metadata);
  if (entry === null || what === undefined || !meta.success) return null;
  return {
    subject: `A connected account changed in ${businessName}`,
    text:
      `A ${meta.data.provider} account (${meta.data.kind}) ${what} in ${businessName} on ` +
      `Marketing OS, at ${entry.createdAt.toISOString()} (UTC).\n\n` +
      `See who did it in the activity log: ${appLink('/activity')}\n\n` +
      'If you or your team did not make this change, sign in and check your connected accounts.\n',
  };
}

export function emailAlertHandler(deps: EmailAlertDependencies) {
  return defineJob(emailAlertJob, async ({ payload, ctx, logger }): Promise<EmailAlertResult> => {
    const business = await ctx.db.business.findFirst({
      where: { deletedAt: null },
      select: { id: true, name: true },
    });
    if (business === null) return { sent: 0, reason: 'nothing_to_send' };
    const appLink = (path: string) => `${deps.webAppUrl}/b/${business.id}${path}`;

    // One alert type so far (approvals_pending follows with the approvals inbox).
    const message = await vaultChangedMessage(ctx, payload.entityId, business.name, appLink);
    if (message === null) return { sent: 0, reason: 'nothing_to_send' };

    const members = await ctx.db.membership.findMany({
      where: { status: 'active', role: { in: [...RECIPIENTS[payload.alert]] } },
      select: { user: { select: { email: true } } },
    });
    const to = [...new Set(members.map((m) => m.user.email))];
    for (const address of to) await deps.email.send({ to: address, ...message });
    logger.info({ alert: payload.alert, recipients: to.length }, 'email alert sent');
    return { sent: to.length };
  });
}
