/**
 * Write with AI (Week 2 plan day 9; D17 item 7): the gateway action `brain.write_field`.
 *
 * - Permission `drafts.write` (Owner, Admin, Editor). Not approval-class: it only writes a draft.
 * - `check` admits the AI work first (allowance, heavy-task confirmation, per-user rate limit).
 * - `inTransaction` takes the field's lock (brain_field_writes) in the transaction that queues the
 *   job: one AI write per field at a time. A second request while one is queued or running is 409
 *   `ai_write_in_progress` with that job's ID. A lock whose job has finished or is gone (the worker
 *   releases it; a crash may not) is taken over. Two requests at the same moment are settled by the
 *   partial unique index: the loser gets the same 409 (writeBrainFieldHandler).
 * - The job payload holds the lock row's ID only; the instruction stays in the row (rule 8).
 */
import { BRAIN_WRITE_TASK, isAiWritable, type Ai } from '@marketing-os/ai';
import {
  BRAIN_FIELDS,
  brainFieldKeySchema,
  brainWriteRequestSchema,
  type BrainFieldKey,
} from '@marketing-os/contracts';
import { ConflictError, getContext } from '@marketing-os/core';
import type { TenantClient, TenantTransaction } from '@marketing-os/db';
import { defineAction, type ActionDefinition } from '@marketing-os/gateway';
import { brainWriteJob, findJob, type Queues } from '@marketing-os/queue';
import { z } from 'zod';

export const BRAIN_WRITE_ACTION = 'brain.write_field';

export const brainWriteActionInputSchema = brainWriteRequestSchema.extend({
  fieldKey: brainFieldKeySchema.refine(isAiWritable, {
    error: 'Write with AI is not offered for this field',
  }),
  /** The lock row's ID, chosen by the server (UUID v7). */
  writeId: z.uuid(),
});
export type BrainWriteActionInput = z.infer<typeof brainWriteActionInputSchema>;

const LABELS = new Map(BRAIN_FIELDS.map((field) => [field.key, field.label]));

export function aiWriteInProgress(jobId: string | undefined): ConflictError {
  return new ConflictError('AI is already writing this field. Wait for it to finish.', {
    details: { reason: 'ai_write_in_progress', ...(jobId === undefined ? {} : { jobId }) },
  });
}

/** True while the lock's job may still run: queued (also still in the outbox), running, retrying. */
async function jobIsLive(
  queues: Queues,
  db: TenantClient | TenantTransaction,
  jobId: string,
): Promise<boolean> {
  const job = await findJob(queues, jobId);
  if (job !== undefined) return job.state !== 'completed' && job.state !== 'failed';
  const waiting = await db.outboxEvent.findFirst({
    where: { jobId, sentAt: null },
    select: { id: true },
  });
  return waiting !== null;
}

/** The field's active lock, released first when its job is no longer live. Null when free. */
export async function liveFieldWrite(
  queues: Queues,
  db: TenantClient | TenantTransaction,
  fieldKey: BrainFieldKey,
  now: Date,
): Promise<{ jobId: string } | null> {
  const active = await db.brainFieldWrite.findFirst({ where: { fieldKey, active: true } });
  if (active === null) return null;
  if (await jobIsLive(queues, db, active.jobId)) return { jobId: active.jobId };
  await db.brainFieldWrite.updateMany({
    where: { id: active.id, active: true },
    data: { active: false, releasedAt: now },
  });
  return null;
}

export function brainWriteFieldAction(deps: {
  ai: Pick<Ai, 'admit'>;
  queues: Queues;
  now: () => Date;
}): ActionDefinition {
  return defineAction({
    type: BRAIN_WRITE_ACTION,
    permission: 'drafts.write',
    needsApproval: false,
    input: brainWriteActionInputSchema,
    job: brainWriteJob,
    toJobPayload: (input, base) => ({
      businessId: base.businessId,
      correlationId: base.correlationId,
      ...(base.userId === undefined ? {} : { userId: base.userId }),
      writeId: input.writeId,
    }),
    describe: (input) => ({
      title: 'Write with AI',
      summary: `AI writes a draft of "${LABELS.get(input.fieldKey) ?? input.fieldKey}".`,
      details: [],
    }),
    check: async (input) => {
      await deps.ai.admit({ task: BRAIN_WRITE_TASK, confirmed: input.confirmed === true });
    },
    inTransaction: async (tx, input, jobId) => {
      const now = deps.now();
      const live = await liveFieldWrite(deps.queues, tx, input.fieldKey, now);
      if (live !== null) throw aiWriteInProgress(live.jobId);
      const ctx = getContext();
      await tx.brainFieldWrite.create({
        data: {
          id: input.writeId,
          businessId: ctx.requireBusinessId(),
          fieldKey: input.fieldKey,
          jobId,
          instruction: input.instruction ?? null,
          createdByUserId: ctx.userId ?? null,
        },
      });
    },
  });
}
