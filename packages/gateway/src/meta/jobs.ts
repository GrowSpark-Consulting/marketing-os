/**
 * Meta job types (day 13; D23). Payloads hold IDs only (CLAUDE.md rule 8): never a token.
 *
 * - `meta.assets_sync`: Refresh, or the sync after a connect when Meta was slow.
 * - `meta.token_health`: the daily check of one business (a hidden scheduled task): the token, then
 *   (day 15) the same asset sync as Refresh; it schedules the next day's check itself while the
 *   connection exists.
 * - `meta.data_deletion`: Meta's deauthorise or data-deletion callback, for one affected business.
 */
import { jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';

export const metaAssetsSyncJob = jobType({
  name: 'meta.assets_sync',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ connectionId: z.uuid() }),
});

export const metaTokenHealthJob = jobType({
  name: 'meta.token_health',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    connectionId: z.uuid(),
    /** The UTC day it is for (YYYY-MM-DD): one check per business per day. */
    day: z.iso.date(),
  }),
  jobId: (payload) => `meta-token-health-${payload.businessId}-${payload.day}`,
  restartAfterMs: 60 * 60 * 1000,
});

export const metaDataDeletionJob = jobType({
  name: 'meta.data_deletion',
  queue: 'default',
  actor: 'system',
  whileLocked: true,
  schema: jobPayloadBaseSchema.extend({
    deletionId: z.uuid(),
    connectionId: z.uuid(),
    kind: z.enum(['deauthorize', 'data_deletion']),
  }),
  jobId: (payload) => `meta-data-deletion-${payload.deletionId}-${payload.businessId}`,
});

// ---- Day 16: lead forms and leads ---------------------------------------------------------------------

/**
 * `meta.lead_process`: one lead announced by Meta's webhook, in the business the Page belongs to. The
 * job reads the lead from Meta with the Page token and writes it into contacts. IDs only. One job per
 * business and Meta lead ID, so a repeated webhook call can never queue it twice.
 */
export const metaLeadProcessJob = jobType({
  name: 'meta.lead_process',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    metaLeadId: z.string().regex(/^\d{1,32}$/),
    pageId: z.string().regex(/^\d{1,32}$/),
    webhookEventId: z.uuid(),
  }),
  jobId: (payload) => `meta-lead-${payload.businessId}-${payload.metaLeadId}`,
});

/**
 * `meta.leads_safety_net`: every 15 minutes while the business has a subscribed Page (a hidden
 * system task, rule 8): reads recent leads of its recently used forms and adds any the webhook
 * missed.
 */
export const metaLeadsSafetyNetJob = jobType({
  name: 'meta.leads_safety_net',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema,
  restartAfterMs: 15 * 60 * 1000,
});

/**
 * `meta.leads_cleanup`: deletes raw Meta lead payloads 30 days after they arrived (Week 3 plan D18)
 * and webhook events older than 30 days; runs when the oldest one is due (a hidden system task).
 */
export const metaLeadsCleanupJob = jobType({
  name: 'meta.leads_cleanup',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema,
  restartAfterMs: 60 * 60 * 1000,
});

// ---- Day 18: campaign drafts ----------------------------------------------------------------------------

/**
 * `meta.ad_images_send`: sends the images of a campaign draft that Meta does not have yet to the ad
 * account's image library (ad-images.ts). Queued by a save of the draft's step 3.
 */
export const metaAdImagesSendJob = jobType({
  name: 'meta.ad_images_send',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ draftId: z.uuid() }),
});

/**
 * `meta.ad_video` (day 22): takes one video to the ad account and waits until Meta has prepared it
 * (ad-videos.ts). A hidden scheduled task that repeats itself. `videoId`: our meta_ad_videos row.
 */
export const metaAdVideoJob = jobType({
  name: 'meta.ad_video',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ videoId: z.uuid() }),
});

// ---- Day 19: publishing campaigns -----------------------------------------------------------------------

/**
 * What a publish and a delete job carry. The campaign is the one whose `job_id` is this job, so an older job
 * can never work on it. `forJobId`: a second look for that job, after another run of it still held the
 * campaign.
 */
const campaignJobSchema = jobPayloadBaseSchema.extend({
  approvalId: z.uuid().optional(),
  forJobId: z.string().max(200).optional(),
});

/** `meta.campaign_publish`: makes the campaign on Meta, paused, then switches it on (campaign-publish.ts). */
export const metaCampaignPublishJob = jobType({
  name: 'meta.campaign_publish',
  queue: 'default',
  actor: 'system',
  schema: campaignJobSchema,
});

/** `meta.campaign_delete`: deletes on Meta what an unfinished publish made. */
export const metaCampaignDeleteJob = jobType({
  name: 'meta.campaign_delete',
  queue: 'default',
  actor: 'system',
  schema: campaignJobSchema,
});

// Day 20 (D30): after it is switched on.
/**
 * `meta.campaign_pause`: pauses every campaign that names this job, one or many. With `forJobId`: once more,
 * after a call of an older job may have been on its way.
 */
export const metaCampaignPauseJob = jobType({
  name: 'meta.campaign_pause',
  queue: 'default',
  actor: 'system',
  whileLocked: true,
  schema: campaignJobSchema,
});
/** `meta.campaign_change`: a resume or a new budget, for the campaign that names this job. */
export const metaCampaignChangeJob = jobType({
  name: 'meta.campaign_change',
  queue: 'default',
  actor: 'system',
  schema: campaignJobSchema,
});
/** The hidden system tasks of campaign-sync-tasks.ts. */
const syncJob = (name: string) =>
  jobType({
    name,
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema,
    restartAfterMs: 60 * 60 * 1000,
  });
export const metaCampaignStatusSyncJob = syncJob('meta.campaign_status_sync');
export const metaInsightsSyncJob = syncJob('meta.insights_sync');
export const metaInsightsResyncJob = syncJob('meta.insights_resync');
/** Day 23: tells Owners and Admins when a Page stopped bringing leads (no-leads.ts). */
export const metaNoLeadsCheckJob = syncJob('meta.no_leads_check');

/** `meta.campaign_start`: the scheduled start (Module 6): the last checks again, then switched on. */
export const metaCampaignStartJob = jobType({
  name: 'meta.campaign_start',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ campaignId: z.uuid() }),
});
