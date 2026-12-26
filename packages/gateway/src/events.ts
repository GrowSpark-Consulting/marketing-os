/**
 * Event recorders for what packages/vault and packages/ai report (Week 1 plan days 4–6):
 *
 * - vaultChangeRecorder: the vault's `onChange` hook. Every secret add, replace, revoke and status
 *   change becomes an activity entry; add, replace and revoke also queue the Owners' email alert
 *   (`email.alert`, vault_changed) through the outbox, in the same transaction as the entry.
 *   Except Page tokens (`meta_page`, day 15): they are derived from the Facebook connection the
 *   Owner made (whose own token change is emailed) and follow the shared Pages automatically, so
 *   they are logged but not emailed one by one (Resend Free: 100 emails a day).
 * - aiEventRecorder: the AI layer's `events`. The month's usage reaching 80% / 100%, AI paused, and
 *   (from the resume script) AI resumed, recorded as the system in the business of the call.
 *
 * Neither ever sees a token value: the vault event carries metadata only.
 */
import type { AiEvents } from '@marketing-os/ai';
import { getContext, recordActivity, type TenantDatabase } from '@marketing-os/core';
import { enqueueInTransaction } from '@marketing-os/queue';
import { emailAlertJob } from './jobs/email-alert.js';
import { APPROVER_ROLES, notifyRoles } from './notifications.js';
import { asSystem } from './system-context.js';

/** What the vault reports after a change (SecretChangeEvent in packages/vault, without IDs of who). */
export interface VaultChange {
  action: 'secret.created' | 'secret.replaced' | 'secret.revoked' | 'secret.status_changed';
  secretId: string;
  kind: string;
  provider: string;
  externalRef: string;
  status: string;
}

/** Returns the vault's onChange hook. Runs in the business context of the vault call. */
export function vaultChangeRecorder(): (change: VaultChange) => Promise<void> {
  return async (change) => {
    const ctx = getContext();
    await ctx.db.$transaction(async (tx) => {
      const entry = await recordActivity(
        change.action,
        { type: 'secret', id: change.secretId },
        null,
        {
          kind: change.kind,
          provider: change.provider,
          externalRef: change.externalRef,
          status: change.status,
        },
        tx,
      );
      if (change.action !== 'secret.status_changed' && change.kind !== 'meta_page') {
        await enqueueInTransaction(tx, emailAlertJob, {
          businessId: ctx.requireBusinessId(),
          correlationId: ctx.correlationId,
          ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
          alert: 'vault_changed',
          entityId: entry.id,
        });
      }
    });
  };
}

const ALLOWANCE_NOTICES = {
  warning: {
    title: 'AI usage at 80%',
    body: "This month's AI usage has reached 80% of your allowance.",
  },
  reached: {
    title: 'AI allowance used up',
    body: "This month's AI allowance is used up. AI features are off until next month.",
  },
} as const;

/**
 * The AI layer's event hooks, as the system in the business of the AI call:
 * - allowance 80% / 100%: Owners and Admins are notified once per level per month (the notification
 *   dedupe key), and the activity log records it once; a call crossing the same level at the same
 *   moment writes nothing more.
 * - AI paused: activity entry and a notification to Owners and Admins of this business (the pause is
 *   for the whole deployment; other businesses see the paused message when they use AI).
 */
export function aiEventRecorder(database: TenantDatabase): AiEvents {
  return {
    onAllowanceLevel: (change) =>
      asSystem(database, () =>
        getContext().db.$transaction(async (tx) => {
          const notice = ALLOWANCE_NOTICES[change.level];
          const created = await notifyRoles(
            APPROVER_ROLES,
            {
              type: `ai.allowance_${change.level}`,
              title: notice.title,
              body: notice.body,
              path: '/settings',
              entity: null,
              dedupeKey: `ai.allowance_${change.level}:${change.periodStart}`,
            },
            tx,
          );
          if (created === 0) return;
          await recordActivity(
            `ai.allowance_${change.level}`,
            null,
            null,
            {
              level: change.level,
              creditsUsed: change.creditsUsed,
              allowanceCredits: change.allowanceCredits,
              periodStart: change.periodStart,
            },
            tx,
          );
        }),
      ),
    onPaused: (event) =>
      asSystem(database, () =>
        getContext().db.$transaction(async (tx) => {
          await recordActivity(
            'ai.paused',
            null,
            null,
            {
              since: event.since,
              ...(event.providerCode === undefined ? {} : { providerCode: event.providerCode }),
            },
            tx,
          );
          await notifyRoles(
            APPROVER_ROLES,
            {
              type: 'ai.paused',
              title: 'AI is paused',
              body: 'AI features are paused for the moment. Our team has been alerted and is on it.',
              path: null,
              entity: null,
              dedupeKey: `ai.paused:${event.since}`,
            },
            tx,
          );
        }),
      ),
  };
}
