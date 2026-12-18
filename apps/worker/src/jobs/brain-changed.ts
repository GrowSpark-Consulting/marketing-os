/**
 * Handler of the `brain.changed` job (packages/queue jobs/brain-changed.ts): brings the search
 * memory (brain_chunks) in line with the accepted Brain of the job's business. Only changed text is
 * embedded; an unchanged Brain makes no AI call.
 */
import { syncBrainMemory, type Ai, type BrainMemorySyncResult } from '@marketing-os/ai';
import type { BrainMemoryStore } from '@marketing-os/db';
import { brainChangedJob, defineJob } from '@marketing-os/queue';

export function brainChangedHandler(deps: { ai: Ai; brainMemory: BrainMemoryStore }) {
  return defineJob(brainChangedJob, ({ jobId }): Promise<BrainMemorySyncResult> =>
    syncBrainMemory({ ai: deps.ai, store: deps.brainMemory }, { jobId }),
  );
}
