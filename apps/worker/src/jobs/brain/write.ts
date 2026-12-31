/**
 * Handler of `brain.write` (packages/queue jobs/brain-sources.ts; Week 2 plan day 9; D17 item 7):
 * Write with AI for one field.
 *
 * - Reads the lock row (field key, the user's instruction), the accepted Brain (never drafts) and
 *   the field's accepted value; writes the field with the light task `brain.write`
 *   (packages/ai brain-draft.ts: quoted input, validation, one retry).
 * - In one transaction: the field's pending draft is superseded by the new one (never the accepted
 *   value), the activity is logged, and the lock is released. "Nothing to write" releases the lock
 *   and returns `draft: null`, keeping any earlier draft.
 * - A lock taken over meanwhile (its request was considered stale) means a newer write owns the
 *   field: this run writes nothing. On a final failure the lock is released so the field is free.
 */
import { readBrainTextSources, writeBrainField, type Ai } from '@marketing-os/ai';
import { brainFieldKeySchema } from '@marketing-os/contracts';
import { readStoredBrainFields, recordActivity } from '@marketing-os/core';
import { brainWriteJob, defineJob, type BrainWriteResult } from '@marketing-os/queue';
import type { JsonInput } from './rows.js';

export interface BrainWriteDependencies {
  ai: Pick<Ai, 'generateJson'>;
  now?: () => Date;
}

const AI_REASON = 'Write with AI, asked for by a member of the business.';

export function brainWriteHandler(deps: BrainWriteDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    brainWriteJob,
    async ({ payload, jobId, ctx, willRetry }): Promise<BrainWriteResult> => {
      const write = await ctx.db.brainFieldWrite.findFirst({ where: { id: payload.writeId } });
      if (write === null) return { draft: null };
      if (!write.active) {
        // A re-run after this job already finished: report what it wrote.
        const done = await ctx.db.brainDraft.findFirst({
          where: { jobId, fieldKey: write.fieldKey },
        });
        return {
          draft:
            done === null ? null : { fieldKey: done.fieldKey, draftId: done.id, value: done.value },
        };
      }
      const release = () =>
        ctx.db.brainFieldWrite.updateMany({
          where: { id: write.id, active: true },
          data: { active: false, releasedAt: now() },
        });
      const key = brainFieldKeySchema.safeParse(write.fieldKey);
      if (!key.success) {
        await release();
        return { draft: null };
      }
      const fieldKey = key.data;

      let value: unknown;
      try {
        const [sources, brain] = await Promise.all([
          readBrainTextSources(),
          ctx.db.businessBrain.findFirst({ select: { fields: true } }),
        ]);
        value = await writeBrainField(deps.ai, {
          fieldKey,
          instruction: write.instruction ?? undefined,
          facts: sources.filter((source) => source.sourceKey !== fieldKey).map((s) => s.text),
          currentValue: readStoredBrainFields(brain?.fields)[fieldKey]?.value,
          jobId,
        });
      } catch (error) {
        if (!willRetry(error)) await release();
        throw error;
      }

      return ctx.db.$transaction(async (tx) => {
        const at = now();
        const released = await tx.brainFieldWrite.updateMany({
          where: { id: write.id, active: true },
          data: { active: false, releasedAt: at },
        });
        if (released.count === 0 || value === null) return { draft: null };
        await tx.brainDraft.updateMany({
          where: { fieldKey, status: 'pending' },
          data: { status: 'superseded', decidedAt: at },
        });
        const draft = await tx.brainDraft.create({
          data: {
            businessId: ctx.requireBusinessId(),
            fieldKey,
            value: value as JsonInput,
            instruction: write.instruction,
            createdByType: 'ai',
            createdByUserId: write.createdByUserId,
            jobId,
          },
        });
        await recordActivity(
          'brain.draft_written',
          { type: 'brain_draft', id: draft.id },
          AI_REASON,
          { field: fieldKey },
          tx,
        );
        return { draft: { fieldKey, draftId: draft.id, value } };
      });
    },
    ({ payload, ctx }) =>
      ctx.db.brainFieldWrite.updateMany({
        where: { id: payload.writeId, active: true },
        data: { active: false, releasedAt: now() },
      }),
  );
}
