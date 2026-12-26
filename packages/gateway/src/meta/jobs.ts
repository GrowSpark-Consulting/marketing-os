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
});

export const metaDataDeletionJob = jobType({
  name: 'meta.data_deletion',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    deletionId: z.uuid(),
    connectionId: z.uuid(),
    kind: z.enum(['deauthorize', 'data_deletion']),
  }),
  jobId: (payload) => `meta-data-deletion-${payload.deletionId}-${payload.businessId}`,
});
