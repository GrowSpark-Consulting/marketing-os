/**
 * Handler of `brain.draft` (packages/queue jobs/brain-sources.ts; Week 2 plan day 9; D17): the
 * saved source text of one website scan or brochure → found items, through the AI tasks
 * `brain.scan` (website) or `brain.extract` (brochure), both medium and without a cost notice.
 *
 * - Writes found items only, never accepted Brain values and never drafts: nothing is accepted
 *   before the person confirms the card. `selected` / `currentValue` are worked out when the card is
 *   read, against the Brain at that moment.
 * - Validation, the single retry and the partial save are in packages/ai (brain-draft.ts).
 * - The scan becomes `completed` (the brochure `ready`) in the same transaction as its items.
 * - When the AI cannot run (allowance reached, AI paused, or the last retry failed) a website scan
 *   still completes with the items found by pattern, so onboarding never stops; a brochure, which
 *   has nothing without AI, fails with `extraction_failed`.
 */
import {
  BRAIN_EXTRACT_TASK,
  BRAIN_SCAN_TASK,
  draftFoundItems,
  type Ai,
  type BrainDraftTask,
  type DraftSource,
  type FoundCandidate,
} from '@marketing-os/ai';
import { recordActivity, type ExecutionContext } from '@marketing-os/core';
import { brainDraftJob, defineJob, type BrainDraftResult } from '@marketing-os/queue';
import { businessLocale, foundItemRows, type BrainParent } from './rows.js';

export interface BrainDraftDependencies {
  ai: Pick<Ai, 'generateJson'>;
  now?: () => Date;
}

const AI_REASON = {
  scan: 'Read the business website to suggest Business Brain values for the person to confirm.',
  brochure:
    'Read the uploaded brochure to suggest Business Brain values for the person to confirm.',
} as const;

async function finish(
  ctx: ExecutionContext,
  parent: BrainParent,
  candidates: readonly FoundCandidate[],
  sourceUrl: string | null,
  now: Date,
): Promise<number> {
  return ctx.db.$transaction(async (tx) => {
    const where =
      'scanId' in parent ? { scanId: parent.scanId } : { brochureId: parent.brochureId };
    const existing = await tx.brainFoundItem.count({ where });
    if (candidates.length > 0) {
      await tx.brainFoundItem.createMany({
        data: foundItemRows(parent, candidates, sourceUrl, existing),
      });
    }
    const foundCount = existing + candidates.length;
    if ('scanId' in parent) {
      await tx.brainWebsiteScan.update({
        where: { id: parent.scanId },
        data: { state: 'completed', finishedAt: now, jobId: null },
      });
      await recordActivity(
        'brain.scan_completed',
        { type: 'brain_website_scan', id: parent.scanId },
        AI_REASON.scan,
        { foundCount },
        tx,
      );
    } else {
      await tx.brainBrochure.update({
        where: { id: parent.brochureId },
        data: { status: 'ready', finishedAt: now, jobId: null },
      });
      await recordActivity(
        'brain.brochure_ready',
        { type: 'brain_brochure', id: parent.brochureId },
        AI_REASON.brochure,
        { foundCount },
        tx,
      );
    }
    return foundCount;
  });
}

async function failBrochure(ctx: ExecutionContext, brochureId: string, now: Date): Promise<void> {
  await ctx.db.$transaction(async (tx) => {
    const updated = await tx.brainBrochure.updateMany({
      where: { id: brochureId, status: 'extracting' },
      data: { status: 'failed', failureReason: 'extraction_failed', finishedAt: now, jobId: null },
    });
    if (updated.count === 0) return;
    await recordActivity(
      'brain.brochure_failed',
      { type: 'brain_brochure', id: brochureId },
      AI_REASON.brochure,
      { reason: 'extraction_failed' },
      tx,
    );
  });
}

/** The parent and its source text, or undefined when there is nothing (left) to draft. */
async function load(
  ctx: ExecutionContext,
  payload: { scanId?: string | undefined; brochureId?: string | undefined },
) {
  if (payload.scanId !== undefined) {
    const scan = await ctx.db.brainWebsiteScan.findFirst({ where: { id: payload.scanId } });
    if (scan?.state !== 'running') return undefined;
    const sources = await ctx.db.brainSourceText.findMany({
      where: { scanId: scan.id },
      orderBy: { position: 'asc' },
    });
    return {
      parent: { scanId: scan.id } as BrainParent,
      task: BRAIN_SCAN_TASK as BrainDraftTask,
      sourceUrl: scan.url,
      sources: sources.map((row): DraftSource => ({
        origin: row.url ?? scan.url,
        title: row.title,
        text: row.content,
      })),
    };
  }
  if (payload.brochureId === undefined) return undefined;
  const brochure = await ctx.db.brainBrochure.findFirst({ where: { id: payload.brochureId } });
  if (brochure?.status !== 'extracting') return undefined;
  const sources = await ctx.db.brainSourceText.findMany({
    where: { brochureId: brochure.id },
    orderBy: { position: 'asc' },
  });
  return {
    parent: { brochureId: brochure.id } as BrainParent,
    task: BRAIN_EXTRACT_TASK as BrainDraftTask,
    sourceUrl: null,
    // The user's file name is not sent: the text is enough.
    sources: sources.map((row): DraftSource => ({
      origin: 'Uploaded brochure',
      title: row.title,
      text: row.content,
    })),
  };
}

export function brainDraftHandler(deps: BrainDraftDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    brainDraftJob,
    async ({ payload, jobId, ctx, logger, willRetry }): Promise<BrainDraftResult> => {
      const work = await load(ctx, payload);
      if (work === undefined) return { foundCount: 0, aiCalls: 0 };
      const { currency } = await businessLocale();

      let drafted;
      try {
        drafted = await draftFoundItems(deps.ai, work.task, {
          sources: work.sources,
          currency,
          jobId,
        });
      } catch (error) {
        if (willRetry(error)) throw error;
        logger.warn({ task: work.task }, 'brain draft: AI unavailable, finishing without AI');
        if ('scanId' in work.parent) {
          const foundCount = await finish(ctx, work.parent, [], work.sourceUrl, now());
          return { foundCount, aiCalls: 0 };
        }
        await failBrochure(ctx, work.parent.brochureId, now());
        throw error;
      }
      if (drafted.droppedParts > 0) {
        logger.warn(
          { task: work.task, droppedParts: drafted.droppedParts },
          'brain draft: partial',
        );
      }
      const foundCount = await finish(ctx, work.parent, drafted.items, work.sourceUrl, now());
      return { foundCount, aiCalls: drafted.calls };
    },
    async ({ payload, ctx }) => {
      const work = await load(ctx, payload);
      if (work === undefined) return;
      if ('scanId' in work.parent) await finish(ctx, work.parent, [], work.sourceUrl, now());
      else await failBrochure(ctx, work.parent.brochureId, now());
    },
  );
}
