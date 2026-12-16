/**
 * Event recorders for what packages/vault and packages/ai report (Week 1 plan days 4–6):
 *
 * - vaultChangeRecorder: the vault's `onChange` hook. Every secret add, replace, revoke and status
 *   change becomes an activity entry; add, replace and revoke also queue the Owners' email alert
 *   (`email.alert`, vault_changed) through the outbox, in the same transaction as the entry.
 * - aiEventRecorder: the AI layer's `events`. The month's usage reaching 80% / 100%, AI paused, and
 *   (from the resume script) AI resumed, recorded as the system in the business of the call.
 *
 * Neither ever sees a token value: the vault event carries metadata only.
 */
import type { AiAllowanceLevelChange, AiEvents, AiPauseEvent } from '@marketing-os/ai';
import { getContext, recordActivity, type TenantDatabase } from '@marketing-os/core';
import { enqueueInTransaction } from '@marketing-os/queue';
import { emailAlertJob } from './jobs/email-alert.js';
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
      if (change.action !== 'secret.status_changed') {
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

/** Extra follow-up for AI events (day 6 group B: notifications to Owners and Admins). */
export interface AiEventFollowUp {
  allowanceLevel?: (change: AiAllowanceLevelChange) => Promise<boolean>;
  paused?: (event: AiPauseEvent) => Promise<void>;
}

/**
 * The AI layer's event hooks: activity entries as the system in the business of the AI call.
 * `followUp.allowanceLevel` returns false when this level was already handled this month (another
 * call crossed it at the same moment); no second activity entry is written then.
 */
export function aiEventRecorder(
  database: TenantDatabase,
  followUp: AiEventFollowUp = {},
): AiEvents {
  return {
    onAllowanceLevel: (change) =>
      asSystem(database, async () => {
        const first =
          followUp.allowanceLevel === undefined ? true : await followUp.allowanceLevel(change);
        if (!first) return;
        await recordActivity(`ai.allowance_${change.level}`, null, null, {
          level: change.level,
          creditsUsed: change.creditsUsed,
          allowanceCredits: change.allowanceCredits,
          periodStart: change.periodStart,
        });
      }),
    onPaused: (event) =>
      asSystem(database, async () => {
        await recordActivity('ai.paused', null, null, {
          since: event.since,
          ...(event.providerCode === undefined ? {} : { providerCode: event.providerCode }),
        });
        if (followUp.paused !== undefined) await followUp.paused(event);
      }),
  };
}
