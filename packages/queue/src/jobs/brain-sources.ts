/**
 * Day 9 Brain jobs (Week 2 plan day 9; D17). The handlers live in apps/worker (they need the AI
 * layer, storage and the website reader); the types are here so the API and other jobs can queue
 * them. Payloads hold IDs only (CLAUDE.md rule 8): the URL, the file, the user's instruction and the
 * text are read from the database by the handler.
 *
 * - `brain.website_scan` (default queue): reads the site with the safe reader, saves each page's
 *   text in brain_sources and the facts found by pattern as found items, then queues `brain.draft`.
 * - `brain.brochure_extract` (default queue): checks the uploaded file's real type, extracts its
 *   text (no AI) into brain_sources, then queues `brain.draft`.
 * - `brain.brochure_cleanup` (default queue; scheduled one hour after the upload link through
 *   scheduleTask): a brochure still `uploading` then fails as `upload_expired` and its file is removed.
 * - `brain.draft` (ai queue, background priority): source text → found items through the AI tasks
 *   `brain.scan` / `brain.extract`. Writes found items only, never accepted values.
 * - `brain.write` (ai queue, no priority: runs first): Write with AI for one field; writes the
 *   field's pending draft.
 *
 * Each job ID is derived from its row, so queueing the same work twice is ignored while it exists.
 */
import { z } from 'zod';
import { BACKGROUND_PRIORITY, jobPayloadBaseSchema, jobType } from '../job-type.js';

export const brainWebsiteScanJob = jobType({
  name: 'brain.website_scan',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ scanId: z.uuid() }),
  jobId: (payload) => `brain-scan-${payload.scanId}`,
});

export const brainBrochureExtractJob = jobType({
  name: 'brain.brochure_extract',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ brochureId: z.uuid() }),
  jobId: (payload) => `brain-brochure-${payload.brochureId}`,
});

export const brainBrochureCleanupJob = jobType({
  name: 'brain.brochure_cleanup',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ brochureId: z.uuid() }),
  jobId: (payload) => `brain-brochure-cleanup-${payload.brochureId}`,
  restartAfterMs: 60 * 60 * 1000,
});

/** An upload not completed within this time is removed (contracts brain-sources.ts). */
export const BROCHURE_UPLOAD_EXPIRY_MS = 60 * 60 * 1000;

export const brainDraftJob = jobType({
  name: 'brain.draft',
  queue: 'ai',
  actor: 'ai',
  priority: BACKGROUND_PRIORITY,
  schema: jobPayloadBaseSchema
    .extend({ scanId: z.uuid().optional(), brochureId: z.uuid().optional() })
    .refine((payload) => (payload.scanId === undefined) !== (payload.brochureId === undefined), {
      error: 'Exactly one of scanId and brochureId',
    }),
  jobId: (payload) => `brain-draft-${payload.scanId ?? payload.brochureId ?? 'none'}`,
});

export const brainWriteJob = jobType({
  name: 'brain.write',
  queue: 'ai',
  actor: 'ai',
  /** The brain_field_writes row (field key, instruction, the lock). */
  schema: jobPayloadBaseSchema.extend({ writeId: z.uuid() }),
  jobId: (payload) => `brain-write-${payload.writeId}`,
});

/** What `brain.write` returns (GET …/jobs/{jobId} shows it as `draft`). */
export interface BrainWriteResult {
  draft: { fieldKey: string; draftId: string; value: unknown } | null;
}

/** What `brain.draft` returns: counts only. */
export interface BrainDraftResult {
  foundCount: number;
  aiCalls: number;
}
