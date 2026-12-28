/**
 * Worker handlers for the Meta jobs (day 13; D23). The worker builds one MetaConnections service
 * (with the vault and the Meta client) and passes it here.
 */
import { getContext, recordActivity } from '@marketing-os/core';
import { defineJob } from '@marketing-os/queue';
import { notifyRoles } from '../notifications.js';
import type { AdImages } from './ad-images.js';
import type { AdVideos } from './ad-videos.js';
import type { CampaignControl } from './campaign-control.js';
import type { CampaignPublisher } from './campaign-publish.js';
import type { CampaignSync } from './campaign-sync.js';
import type { MetaConnections } from './connections.js';
import {
  metaAdImagesSendJob,
  metaAdVideoJob,
  metaAssetsSyncJob,
  metaCampaignChangeJob,
  metaCampaignDeleteJob,
  metaCampaignPauseJob,
  metaCampaignPublishJob,
  metaCampaignStartJob,
  metaCampaignStatusSyncJob,
  metaDataDeletionJob,
  metaInsightsResyncJob,
  metaInsightsSyncJob,
  metaNoLeadsCheckJob,
  metaTokenHealthJob,
} from './jobs.js';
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

/**
 * The daily check (day 13; day 15 adds the ad account re-check): the token first; it schedules the
 * next day's check while the connection exists (before anything else can fail, so a Meta outage
 * never ends the daily checks). Then, while the connection is usable, the same asset sync as
 * Refresh: ad accounts, Pixels, Pages and Page tokens re-checked, defaults that can no longer be
 * used cleared, Owners notified of changes only. A failed sync is retried by the job (the token
 * part is idempotent: same day, same notification key, next check already waiting).
 */
export function metaTokenHealthHandler(connections: MetaConnections) {
  return defineJob(metaTokenHealthJob, async ({ payload }) => {
    const ctx = getContext();
    const before = await ctx.db.connectedAccount.findFirst({
      where: { id: payload.connectionId },
      select: { status: true },
    });
    const outcome = await connections.checkToken(payload.connectionId);
    if (outcome === 'skipped') return { outcome, assets: 'skipped' as const };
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
    const assets =
      outcome === 'active' || outcome === 'expiring'
        ? await connections.syncAssetsNow(payload.connectionId, 'daily')
        : ('skipped' as const);
    return { outcome, assets };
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

/** Day 18: the images of a campaign draft → the ad account's image library. */
export function metaAdImagesSendHandler(images: AdImages) {
  return defineJob(metaAdImagesSendJob, async ({ payload, jobId, logger }) => {
    const outcome = await images.sendForDraft({ draftId: payload.draftId, jobId, logger });
    logger.info(outcome, 'ad images sent');
    return outcome;
  });
}

/** Day 22: one video on its way to the ad account. */
export const metaAdVideoHandler = (videos: AdVideos) =>
  defineJob(metaAdVideoJob, ({ payload, jobId, willRetry, logger }) =>
    videos.advance({
      videoId: payload.videoId,
      taskId: payload.scheduledTaskId,
      jobId,
      willRetry,
      logger,
    }),
  );

// ---- Day 19: publishing campaigns -----------------------------------------------------------------------

/** Makes the campaign on Meta, paused, then switches it on (campaign-publish.ts). */
export const metaCampaignPublishHandler = (publisher: CampaignPublisher) =>
  defineJob(metaCampaignPublishJob, ({ payload, jobId, willRetry, logger }) =>
    publisher.publish({ jobId: payload.forJobId ?? jobId, willRetry, logger }),
  );

/** Deletes on Meta what an unfinished publish made. */
export const metaCampaignDeleteHandler = (publisher: CampaignPublisher) =>
  defineJob(metaCampaignDeleteJob, ({ payload, jobId, willRetry, logger }) =>
    publisher.remove({ jobId: payload.forJobId ?? jobId, willRetry, logger }),
  );

/** The scheduled start of a campaign. */
export const metaCampaignStartHandler = (publisher: CampaignPublisher) =>
  defineJob(metaCampaignStartJob, async ({ payload, jobId, willRetry, logger }) => {
    const { campaignId, scheduledTaskId } = payload;
    if (scheduledTaskId === undefined) return { outcome: 'not_current' as const };
    return publisher.start({ campaignId, scheduledTaskId, jobId, willRetry, logger });
  });

// ---- Day 20: after it is switched on (D30) ----------------------------------------------------------------

/** Pauses one campaign or many; works with both publish switches off. */
export const metaCampaignPauseHandler = (control: CampaignControl) =>
  defineJob(metaCampaignPauseJob, ({ payload, jobId, willRetry, logger }) =>
    control.pause({
      jobId: payload.forJobId ?? jobId,
      again: payload.forJobId !== undefined,
      willRetry,
      logger,
    }),
  );

/** Resumes a campaign, or changes its budget. */
export const metaCampaignChangeHandler = (control: CampaignControl) =>
  defineJob(metaCampaignChangeJob, ({ payload, jobId, willRetry, logger }) =>
    control.change({ jobId: payload.forJobId ?? jobId, willRetry, logger }),
  );

/** The hidden tasks of the running campaigns (campaign-sync-tasks.ts). */
export const metaCampaignSyncHandlers = (sync: CampaignSync) => [
  defineJob(metaCampaignStatusSyncJob, ({ payload, logger }) =>
    sync.status({ taskId: payload.scheduledTaskId, logger }),
  ),
  defineJob(metaInsightsSyncJob, ({ payload, logger }) =>
    sync.insights({ taskId: payload.scheduledTaskId, logger, lastDays: false }),
  ),
  defineJob(metaInsightsResyncJob, ({ payload, logger }) =>
    sync.insights({ taskId: payload.scheduledTaskId, logger, lastDays: true }),
  ),
  defineJob(metaNoLeadsCheckJob, ({ payload, logger }) =>
    sync.noLeads({ taskId: payload.scheduledTaskId, logger }),
  ),
];
