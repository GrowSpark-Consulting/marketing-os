/**
 * Handlers of `brain.brochure_extract` and `brain.brochure_cleanup` (packages/queue
 * jobs/brain-sources.ts; Week 2 plan day 9; D20).
 *
 * Extract: reads the uploaded file through packages/storage, checks its real type and extracts the
 * text (brochure-text.ts, no AI). A file that cannot be read fails the brochure with its reason; an
 * unexpected error is retried and, on the last attempt, fails it as `extraction_failed`. Otherwise,
 * in one transaction: the text in brain_sources and `brain.draft` queued (outbox). The brochure stays
 * `extracting` until brain.draft makes it `ready`.
 *
 * Clean-up (scheduled an hour after the upload link): a brochure still `uploading` fails as
 * `upload_expired`, then its file, if any, is deleted. Any other state is left alone.
 */
import { recordActivity, type ExecutionContext } from '@marketing-os/core';
import {
  brainBrochureCleanupJob,
  brainBrochureExtractJob,
  brainDraftJob,
  defineJob,
  enqueueInTransaction,
} from '@marketing-os/queue';
import { assertKeyInBusiness, type Storage } from '@marketing-os/storage';
import { readBrochureText, type BrochureReadFailure } from './brochure-text.js';
import { sha256 } from './rows.js';

export interface BrainBrochureDependencies {
  storage: Pick<Storage, 'read' | 'deleteObject'>;
  now?: () => Date;
}

type FailureReason = BrochureReadFailure | 'extraction_failed' | 'upload_expired';

export type BrainBrochureExtractResult =
  | { outcome: 'drafting'; rows: number }
  | { outcome: 'failed'; reason: FailureReason }
  | { outcome: 'skipped' };

/** Fails a brochure that is still in `from` (and logs it). False when it had moved on. */
async function failBrochure(
  ctx: ExecutionContext,
  brochureId: string,
  from: 'uploading' | 'extracting',
  reason: FailureReason,
  now: Date,
): Promise<boolean> {
  return ctx.db.$transaction(async (tx) => {
    const updated = await tx.brainBrochure.updateMany({
      where: { id: brochureId, status: from },
      data: { status: 'failed', failureReason: reason, finishedAt: now, jobId: null },
    });
    if (updated.count === 0) return false;
    await recordActivity(
      'brain.brochure_failed',
      { type: 'brain_brochure', id: brochureId },
      null,
      { reason },
      tx,
    );
    return true;
  });
}

export function brainBrochureExtractHandler(deps: BrainBrochureDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    brainBrochureExtractJob,
    async ({ payload, ctx, willRetry }): Promise<BrainBrochureExtractResult> => {
      const brochure = await ctx.db.brainBrochure.findFirst({ where: { id: payload.brochureId } });
      if (brochure?.status !== 'extracting') return { outcome: 'skipped' };
      const businessId = ctx.requireBusinessId();

      let read;
      try {
        const bytes = await deps.storage.read(assertKeyInBusiness(brochure.storageKey, businessId));
        read = await readBrochureText(bytes, brochure.contentType);
      } catch (error) {
        if (!willRetry(error)) {
          await failBrochure(ctx, brochure.id, 'extracting', 'extraction_failed', now());
        }
        throw error;
      }
      if (!read.ok) {
        await failBrochure(ctx, brochure.id, 'extracting', read.reason, now());
        return { outcome: 'failed', reason: read.reason };
      }

      const pages = read.pages;
      await ctx.db.$transaction(async (tx) => {
        // A retried run replaces what an earlier run of this brochure wrote.
        await tx.brainSourceText.deleteMany({ where: { brochureId: brochure.id } });
        await tx.brainSourceText.createMany({
          data: pages.map((page, position) => ({
            businessId,
            brochureId: brochure.id,
            title: page.title,
            content: page.text,
            contentHash: sha256(page.text),
            position,
          })),
        });
        const { jobId } = await enqueueInTransaction(tx, brainDraftJob, {
          businessId,
          correlationId: payload.correlationId,
          ...(payload.userId === undefined ? {} : { userId: payload.userId }),
          brochureId: brochure.id,
        });
        await tx.brainBrochure.update({ where: { id: brochure.id }, data: { jobId } });
      });
      return { outcome: 'drafting', rows: pages.length };
    },
    ({ payload, ctx }) =>
      failBrochure(ctx, payload.brochureId, 'extracting', 'extraction_failed', now()),
  );
}

export type BrainBrochureCleanupResult = { outcome: 'expired' | 'kept' | 'gone' };

export function brainBrochureCleanupHandler(deps: BrainBrochureDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    brainBrochureCleanupJob,
    async ({ payload, ctx }): Promise<BrainBrochureCleanupResult> => {
      const brochure = await ctx.db.brainBrochure.findFirst({ where: { id: payload.brochureId } });
      if (brochure === null) return { outcome: 'gone' };
      // The state first, only if still uploading: a complete at the same moment either wins (the
      // file is kept) or gets 409. A retry after a storage outage finds `upload_expired` and deletes.
      const expired =
        brochure.status === 'uploading'
          ? await failBrochure(ctx, brochure.id, 'uploading', 'upload_expired', now())
          : brochure.status === 'failed' && brochure.failureReason === 'upload_expired';
      if (!expired) return { outcome: 'kept' };
      await deps.storage.deleteObject('brochures', brochure.id);
      return { outcome: 'expired' };
    },
  );
}
