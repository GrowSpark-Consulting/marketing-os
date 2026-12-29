/**
 * `business.deletion_stop` (D36): cuts a business that is being deleted off from the outside. Each module's eraser takes
 * its own things down; when all are done, whatever is left in the vault is destroyed. Until then it comes back: every two
 * minutes at first, then every half hour, and after a day it goes on without waiting. Safe to run again.
 */
import { recordActivity } from '@marketing-os/core';
import {
  businessDeletionEmailJob,
  businessDeletionStopJob,
  checkedErasers,
  readBusinessDeletion,
  type BusinessEraser,
} from '@marketing-os/gateway';
import { defineJob, enqueueInTransaction } from '@marketing-os/queue';
import type { Vault } from '@marketing-os/vault';

const MINUTE = 60 * 1000;
export const STOP_GIVES_UP_MS = 24 * 60 * MINUTE;

export interface BusinessStopDependencies {
  erasers: readonly BusinessEraser[];
  vault: Pick<Vault, 'list' | 'revoke'>;
  now?: () => Date;
}

/** Every module's `stop`, also after one of them failed; then the first error is thrown. */
export async function stopEverything(
  erasers: readonly BusinessEraser[],
  force: boolean,
): Promise<'done' | 'wait' | 'cancelled'> {
  let failure: unknown;
  let waits = false;
  for (const eraser of checkedErasers(erasers)) {
    const deletion = await readBusinessDeletion();
    if (deletion === null) return 'cancelled';
    try {
      const answer = await eraser.stop({
        requestedAt: deletion.deletionRequestedAt,
        requestedByUserId: deletion.deletionRequestedByUserId,
        force,
      });
      waits ||= answer === 'wait';
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure as Error;
  return waits ? 'wait' : 'done';
}

async function destroySecrets(vault: BusinessStopDependencies['vault']): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await vault.list({ limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    for (const secret of page.data) {
      if (secret.status !== 'revoked') await vault.revoke(secret.id);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
}

export function businessDeletionStopHandler(deps: BusinessStopDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(businessDeletionStopJob, async ({ ctx, payload }) => {
    const deletion = await readBusinessDeletion();
    if (deletion === null || deletion.deletionStoppedAt !== null) return { outcome: 'skipped' };
    const age = now().getTime() - deletion.deletionRequestedAt.getTime();
    const force = age >= STOP_GIVES_UP_MS;
    const { scheduledTaskId: _task, ...next } = payload;
    const outcome = await stopEverything(deps.erasers, force);
    if (outcome === 'cancelled') return { outcome };
    if (outcome === 'wait' && !force) {
      const runAt = new Date(now().getTime() + (age < 30 * MINUTE ? 2 : 30) * MINUTE);
      await ctx.db.$transaction((tx) =>
        enqueueInTransaction(tx, businessDeletionStopJob, next, { runAt }),
      );
      return { outcome };
    }
    await destroySecrets(deps.vault);
    const stopped = await ctx.db.$transaction(async (tx) => {
      const marked = await tx.business.updateMany({
        where: { deletionRequestedAt: deletion.deletionRequestedAt, deletionStoppedAt: null },
        data: { deletionStoppedAt: now() },
      });
      if (marked.count === 0) return false;
      const running = await tx.campaign.count({ where: { metaState: 'active' } });
      await recordActivity('business.deletion_stopped', null, null, { stillRunning: running }, tx);
      if (running > 0) {
        await enqueueInTransaction(tx, businessDeletionEmailJob, { ...next, about: 'not_paused' });
      }
      return true;
    });
    return { outcome: stopped ? 'done' : 'cancelled' };
  });
}
