/**
 * The media library jobs (Week 2 plan day 12; D22). The handlers live in apps/worker/src/jobs/media.
 *
 * - `media.process` (default queue): checks the real file type from the first bytes in
 *   `media-incoming`, strips metadata (EXIF, GPS), writes the clean file and a 320 px WebP thumbnail
 *   for images into the public `media` area, then deletes the incoming object.
 * - `media.cleanup` (default queue, scheduleTask): `stage: upload` an hour after the upload link (an
 *   upload never completed is removed); `stage: stuck` a day after the upload is complete (an item still
 *   processing has failed); `stage: files` 30 days after a delete (the public files go).
 */
import { z } from 'zod';
import { jobPayloadBaseSchema, jobType } from '../job-type.js';

/** An upload not completed within this time is removed. */
export const MEDIA_UPLOAD_EXPIRY_MS = 60 * 60 * 1000;
/** An item still processing this long after its upload has lost its job: the worker crashed twice. */
export const MEDIA_STUCK_AFTER_MS = 24 * 60 * 60 * 1000;
/** The files of a deleted item are kept this long (D22: 30 days). */
export const MEDIA_DELETED_FILES_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

export const mediaProcessPayloadSchema = jobPayloadBaseSchema.extend({
  mediaId: z.uuid(),
});
export type MediaProcessPayload = z.infer<typeof mediaProcessPayloadSchema>;

export const mediaProcessJob = jobType({
  name: 'media.process',
  queue: 'default',
  actor: 'system',
  schema: mediaProcessPayloadSchema,
  jobId: (payload) => `media.process.${payload.mediaId}`,
});

export const mediaCleanupJob = jobType({
  name: 'media.cleanup',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    mediaId: z.uuid(),
    stage: z.enum(['upload', 'stuck', 'files']),
  }),
  jobId: (payload) => `media-cleanup-${payload.stage}-${payload.mediaId}`,
});
