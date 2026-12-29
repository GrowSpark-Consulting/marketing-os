/**
 * Deleting a business, and changing one's mind (D36; CLAUDE.md rules 12, 19 and 21): the actions `business.delete` and
 * `business.cancel_deletion`. Owner only, with a recent sign-in (the routes declare both); never the AI.
 *
 * Asking locks the business in the transaction that queues the work: from then on only the routes marked `whileLocked`
 * answer and only jobs marked `whileLocked` run; the others wait.
 */
import { ConflictError, getContext, recordActivity } from '@marketing-os/core';
import { enqueueInTransaction, scheduleTask } from '@marketing-os/queue';
import { z } from 'zod';
import { defineAction, type ActionDefinition, type ActionJobBase } from '../actions.js';
import { releaseAllDomains, restoreDomains } from '../domains/claims.js';
import { pauseForDeletion } from '../meta/campaign-changes.js';
import { businessDeletionEmailJob, businessDeletionStopJob, businessEraseJob } from './jobs.js';
import { checkedLockHooks, type BusinessLockHook } from './lock-hooks.js';

export const BUSINESS_DELETE_ACTION = 'business.delete';
export const BUSINESS_CANCEL_DELETION_ACTION = 'business.cancel_deletion';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_GRACE_DAYS = 7;

/** The platform setting `business.deletion_grace_days`: 1 to 90 days; anything else counts as 7. */
export async function deletionGraceDays(platform: {
  getSetting(key: string): Promise<unknown>;
}): Promise<number> {
  const days = z
    .int()
    .min(1)
    .max(90)
    .safeParse(await platform.getSetting('business.deletion_grace_days'));
  return days.success ? days.data : DEFAULT_GRACE_DAYS;
}

const conflict = (reason: string, message: string) =>
  new ConflictError(message, { details: { reason } });

/** The deletion of the current business: what the API shows and the jobs go by. */
export async function readBusinessDeletion() {
  const row = await getContext().db.business.findFirst({
    where: { deletedAt: null },
    select: {
      name: true,
      timezone: true,
      deletionRequestedAt: true,
      deletionRequestedByUserId: true,
      deletionDueAt: true,
      deletionStoppedAt: true,
      eraseStartedAt: true,
    },
  });
  if (row === null || row.deletionRequestedAt === null || row.deletionDueAt === null) return null;
  return { ...row, deletionRequestedAt: row.deletionRequestedAt, deletionDueAt: row.deletionDueAt };
}

const basePayload = (base: ActionJobBase) => ({
  businessId: base.businessId,
  correlationId: base.correlationId,
  ...(base.userId === undefined ? {} : { userId: base.userId }),
});
const payloadNow = () => {
  const ctx = getContext();
  return {
    businessId: ctx.requireBusinessId(),
    correlationId: ctx.correlationId,
    ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
  };
};

export function businessDeletionActions(deps: {
  graceDays: () => Promise<number>;
  now: () => Date;
  /** What each module changes at once when the business is locked or kept. */
  lockHooks: readonly BusinessLockHook[];
}): ActionDefinition[] {
  const lockHooks = checkedLockHooks(deps.lockHooks);
  const remove = defineAction({
    type: BUSINESS_DELETE_ACTION,
    permission: 'business.owner',
    needsApproval: false,
    input: z.strictObject({}),
    job: businessDeletionStopJob,
    toJobPayload: (_input, base) => basePayload(base),
    describe: () => ({
      title: 'Delete this business',
      summary: 'Locks the business now and deletes everything in it after the grace period.',
      details: [],
    }),
    inTransaction: async (tx) => {
      const now = deps.now();
      const dueAt = new Date(now.getTime() + (await deps.graceDays()) * DAY_MS);
      const userId = getContext().userId ?? null;
      const locked = await tx.business.updateMany({
        where: { deletedAt: null, deletionDueAt: null },
        data: {
          deletionRequestedAt: now,
          deletionDueAt: dueAt,
          deletionRequestedByUserId: userId,
        },
      });
      if (locked.count === 0) {
        throw conflict('deletion_already_scheduled', 'This business is already being deleted.');
      }
      await recordActivity(
        'business.deletion_scheduled',
        null,
        null,
        { dueAt: dueAt.toISOString() },
        tx,
      );
      // The ads first: they cost money.
      await pauseForDeletion(tx, { userId, now: deps.now });
      const domains = await releaseAllDomains(tx, now);
      for (const hook of lockHooks) await hook.locked(tx, { domains });
      await scheduleTask(tx, businessEraseJob, payloadNow(), {
        runAt: dueAt,
        module: 'platform',
        title: 'Delete this business',
        hidden: true,
      });
      await enqueueInTransaction(tx, businessDeletionEmailJob, {
        ...payloadNow(),
        about: 'scheduled',
      });
    },
  });

  const cancel = defineAction({
    type: BUSINESS_CANCEL_DELETION_ACTION,
    permission: 'business.owner',
    needsApproval: false,
    input: z.strictObject({}),
    job: businessDeletionEmailJob,
    toJobPayload: (_input, base) => ({ ...basePayload(base), about: 'cancelled' as const }),
    describe: () => ({
      title: 'Keep this business',
      summary: 'Cancels the deletion and unlocks the business.',
      details: [],
    }),
    inTransaction: async (tx) => {
      const asked = await tx.business.findFirst({ select: { deletionRequestedAt: true } });
      const kept = await tx.business.updateMany({
        where: { deletedAt: null, deletionDueAt: { not: null }, eraseStartedAt: null },
        data: {
          deletionRequestedAt: null,
          deletionDueAt: null,
          deletionRequestedByUserId: null,
          deletionStoppedAt: null,
        },
      });
      if (kept.count === 0) {
        const started = await tx.business.count({ where: { eraseStartedAt: { not: null } } });
        throw started > 0
          ? conflict('deletion_started', 'The data is already being deleted.')
          : conflict('deletion_not_scheduled', 'This business is not being deleted.');
      }
      await tx.scheduledTask.updateMany({
        where: { kind: businessEraseJob.name, status: 'scheduled' },
        data: { status: 'cancelled', queueJobId: null, nextRunAt: null },
      });
      await recordActivity('business.deletion_cancelled', null, null, {}, tx);
      const requestedAt = asked?.deletionRequestedAt ?? null;
      const { restored, lost } =
        requestedAt === null
          ? { restored: [], lost: [] }
          : await restoreDomains(tx, getContext().requireBusinessId(), requestedAt, deps.now());
      for (const hook of lockHooks) await hook.unlocked(tx, { domains: restored, lost });
    },
  });

  return [remove, cancel];
}
