/**
 * The `brain.changed` job (Week 2 plan day 8; D17): queued in the same transaction as every accepted
 * Brain change (hand edit, accepted draft, item added, changed, deleted or restored). The worker
 * re-embeds what changed into the search memory (packages/ai, brain-memory.ts). Drafts never queue
 * it and are never embedded.
 *
 * The handler lives in apps/worker (it needs the AI layer); the type is here so the API can queue it.
 * The payload holds IDs only: the job reads the Brain itself, so a run always embeds the latest
 * accepted state, and an extra run costs nothing when nothing changed.
 */
import { BACKGROUND_PRIORITY, jobPayloadBaseSchema, jobType } from '../job-type.js';

export const brainChangedJob = jobType({
  name: 'brain.changed',
  queue: 'ai',
  actor: 'system',
  // Background: never ahead of Write with AI (day 9).
  priority: BACKGROUND_PRIORITY,
  schema: jobPayloadBaseSchema,
});
