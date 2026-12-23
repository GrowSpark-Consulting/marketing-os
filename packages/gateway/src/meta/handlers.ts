/**
 * Worker handlers for the Meta jobs (day 13; D23). The worker builds one MetaConnections service
 * (with the vault and the Meta client) and passes it here.
 */
import { getContext, recordActivity } from '@marketing-os/core';
import { defineJob } from '@marketing-os/queue';
import { notifyRoles } from '../notifications.js';
import type { MetaConnections } from './connections.js';
import { metaAssetsSyncJob, metaDataDeletionJob, metaTokenHealthJob } from './jobs.js';
import { scheduleTokenHealth } from './token-health.js';

/** Refresh, or the sync after a connect when Meta was slow. */
export function metaAssetsSyncHandler(connections: MetaConnections) {
  return defineJob(metaAssetsSyncJob, async ({ payload, willRetry }) => {
    try {
      return { outcome: await connections.syncAssetsNow(payload.connectionId) };
    } catch (error) {
      if (!willRetry(error)) {
        // The last attempt: let a new Refresh start a new job.
        await getContext().db.connectedAccount.updateMany({
          where: { id: payload.connectionId },
          data: { syncJobId: null },
        });
      }
      throw error;
    }
  });
}

const ATTENTION = {
  expiring: {
    title: 'Facebook connection expires soon',
    body: 'The Facebook connection stops working soon. The Owner can reconnect it in Connected Accounts.',
  },
  needs_reconnect: {
    title: 'Facebook connection needs a reconnect',
    body: 'Facebook no longer accepts the connection. The Owner can reconnect it in Connected Accounts.',
  },
} as const;

/** The daily token check; schedules the next one while the connection exists. */
export function metaTokenHealthHandler(connections: MetaConnections) {
  return defineJob(metaTokenHealthJob, async ({ payload }) => {
    const ctx = getContext();
    const before = await ctx.db.connectedAccount.findFirst({
      where: { id: payload.connectionId },
      select: { status: true },
    });
    const outcome = await connections.checkToken(payload.connectionId);
    if (outcome === 'skipped') return { outcome };
    await ctx.db.$transaction(async (tx) => {
      if ((outcome === 'expiring' || outcome === 'needs_reconnect') && before?.status !== outcome) {
        // Owners: only they can reconnect (CLAUDE.md rule 12).
        await notifyRoles(
          ['owner'],
          {
            type: `meta.connection_${outcome}`,
            ...ATTENTION[outcome],
            path: '/settings/connections',
            entity: { type: 'connected_account', id: payload.connectionId },
            dedupeKey: `meta.connection_${outcome}:${payload.day}`,
          },
          tx,
        );
      }
      await scheduleTokenHealth(tx, payload.connectionId, new Date());
    });
    return { outcome };
  });
}

export interface MetaDataDeletionHandlerDependencies {
  /** The Meta callback store's count of businesses left (packages/db, meta-callbacks.ts). */
  markBusinessDone(deletionId: string, now: Date): Promise<void>;
}

/**
 * Meta's deauthorise or data-deletion callback, for one affected business (D23). Runs in that
 * business's context as the system: the token is deleted from the vault (crypto-shredding, D13) and
 * the defaults cleared. Deauthorise: the connection becomes `needs_reconnect` (access_removed). Data
 * deletion: the assets go too and the connection is kept as `disconnected` by the system. Logged;
 * Owners get the vault's email alert. Then the request's count of businesses left goes down; at 0
 * the public status page says `completed`. Running it again changes nothing on the connection.
 */
export function metaDataDeletionHandler(
  connections: MetaConnections,
  deps: MetaDataDeletionHandlerDependencies,
) {
  return defineJob(metaDataDeletionJob, async ({ payload }) => {
    await connections.disconnectBySystem(
      payload.connectionId,
      payload.kind === 'deauthorize' ? 'access_removed' : 'data_deletion',
    );
    await recordActivity(
      'meta.data_deletion_completed',
      { type: 'meta_data_deletion', id: payload.deletionId },
      null,
      { kind: payload.kind, connectionId: payload.connectionId },
    );
    await deps.markBusinessDone(payload.deletionId, new Date());
    return { done: true };
  });
}
