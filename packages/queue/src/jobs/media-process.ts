/**
 * The `media.process` job (Week 2 plan day 12; D22): checks the real file type from the first
 * bytes in `media-incoming`, strips EXIF/GPS metadata and writes a 320 px WebP thumbnail for
 * images into the public `media` area, then deletes the incoming object.
 */
import { z } from 'zod';
import { jobPayloadBaseSchema, jobType } from '../job-type.js';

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
