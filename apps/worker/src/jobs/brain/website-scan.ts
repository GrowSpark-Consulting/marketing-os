/**
 * Handler of `brain.website_scan` (packages/queue jobs/brain-sources.ts; Week 2 plan day 9):
 *
 * 1. Marks the scan `running`, reads the site with the safe reader (packages/core/fetch: public
 *    addresses only, redirects re-checked, robots.txt, size and time limits, at most 10 pages).
 * 2. A refused or unreadable site ends the scan as `failed` with the reader's reason.
 * 3. Otherwise, in one transaction: each page's text in brain_sources, the facts found by pattern
 *    as found items (links, phone, email, tracking, platform: never AI), and `brain.draft` queued
 *    (outbox) to find the rest with AI. The scan stays `running` until brain.draft finishes it.
 *
 * Re-runs are safe: a finished scan is left alone, and a retried run replaces its own rows. A scan
 * removed meanwhile (onboarding got a new address, day 10) is skipped.
 */
import { recordActivity, type ExecutionContext } from '@marketing-os/core';
import { readWebsite, type SafeFetcher, type WebsiteReadFailure } from '@marketing-os/core/fetch';
import {
  brainDraftJob,
  brainWebsiteScanJob,
  defineJob,
  enqueueInTransaction,
} from '@marketing-os/queue';
import { foundItemsFromFacts } from './site-facts.js';
import { businessLocale, foundItemRows, sha256 } from './rows.js';

export interface BrainWebsiteScanDependencies {
  /** The safe fetcher (tests point it at fixture sites). */
  fetcher: SafeFetcher;
  now?: () => Date;
}

export type BrainWebsiteScanResult =
  | { outcome: 'drafting'; pages: number; patternItems: number }
  | { outcome: 'failed'; reason: WebsiteReadFailure }
  | { outcome: 'skipped' };

/** Ends a scan as failed (and logs it). */
export async function failScan(
  ctx: ExecutionContext,
  scanId: string,
  reason: WebsiteReadFailure,
  now: Date,
): Promise<void> {
  await ctx.db.$transaction(async (tx) => {
    const updated = await tx.brainWebsiteScan.updateMany({
      where: { id: scanId, state: { in: ['queued', 'running'] } },
      data: { state: 'failed', failureReason: reason, finishedAt: now, jobId: null },
    });
    if (updated.count === 0) return;
    await recordActivity(
      'brain.scan_failed',
      { type: 'brain_website_scan', id: scanId },
      ctx.actorType === 'ai' ? 'The website scan could not finish.' : null,
      { reason },
      tx,
    );
  });
}

export function brainWebsiteScanHandler(deps: BrainWebsiteScanDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    brainWebsiteScanJob,
    async ({ payload, ctx, willRetry }): Promise<BrainWebsiteScanResult> => {
      const scan = await ctx.db.brainWebsiteScan.findFirst({ where: { id: payload.scanId } });
      if (scan === null || scan.state === 'completed' || scan.state === 'failed') {
        return { outcome: 'skipped' };
      }
      // Onboarding removes the scan when the user gives a new address (D18): then there is nothing
      // to do. A removal later in the run makes the save below fail; the retry then skips.
      const marked = await ctx.db.brainWebsiteScan.updateMany({
        where: { id: scan.id, state: { in: ['queued', 'running'] } },
        data: { state: 'running' },
      });
      if (marked.count === 0) return { outcome: 'skipped' };

      let read;
      try {
        read = await readWebsite(scan.url, { fetcher: deps.fetcher });
      } catch (error) {
        if (!willRetry(error)) await failScan(ctx, scan.id, 'scan_failed', now());
        throw error;
      }
      if (!read.ok) {
        await failScan(ctx, scan.id, read.reason, now());
        return { outcome: 'failed', reason: read.reason };
      }

      const pages = read.pages.filter((page) => page.text.trim() !== '');
      const { country } = await businessLocale();
      const pattern = foundItemsFromFacts(read.facts, read.siteUrl, country);
      if (pages.length === 0) {
        await failScan(ctx, scan.id, 'no_content', now());
        return { outcome: 'failed', reason: 'no_content' };
      }

      const businessId = ctx.requireBusinessId();
      await ctx.db.$transaction(async (tx) => {
        // A retried run replaces what an earlier run of this scan wrote.
        await tx.brainSourceText.deleteMany({ where: { scanId: scan.id } });
        await tx.brainFoundItem.deleteMany({ where: { scanId: scan.id } });
        await tx.brainSourceText.createMany({
          data: pages.map((page, position) => ({
            businessId,
            scanId: scan.id,
            url: page.url.slice(0, 2048),
            title: page.title?.slice(0, 300) ?? null,
            content: page.text,
            contentHash: sha256(page.text),
            position,
          })),
        });
        await tx.brainFoundItem.createMany({
          data: foundItemRows({ scanId: scan.id }, pattern, read.siteUrl, 0),
        });
        const { jobId } = await enqueueInTransaction(tx, brainDraftJob, {
          businessId,
          correlationId: payload.correlationId,
          ...(payload.userId === undefined ? {} : { userId: payload.userId }),
          scanId: scan.id,
        });
        await tx.brainWebsiteScan.update({ where: { id: scan.id }, data: { jobId } });
      });
      return { outcome: 'drafting', pages: pages.length, patternItems: pattern.length };
    },
    ({ payload, ctx }) => failScan(ctx, payload.scanId, 'scan_failed', now()),
  );
}
