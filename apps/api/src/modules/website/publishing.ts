/**
 * Website module, day 24 (Week 4 plan; contracts modules/website/publishing.ts; D33): publish, version history and
 * rollback. Publishing goes only through the gateway action `site.publish` (packages/gateway website-actions.ts): this
 * module gives it the facts (`websiteModule`), and the worker's `site.publish` job builds and stores the snapshot.
 *
 * - An Owner or Admin first gets 409 `confirmation_required` with the summary, then sends the same request with
 *   `confirm` and `summaryVersion`; an Editor's and the AI's wait in the Approvals inbox.
 * - A rollback publishes an earlier snapshot again as a new version: history is never rewritten.
 * - Day 26: `domain.go_live` gets its facts here too; a domain's routes are in domains.ts.
 */
import {
  DOMAIN_GO_LIVE_ACTION,
  DOMAIN_MODE_OPTIONS,
  SITE_PUBLISH_ACTION,
  domainNotReadyReason,
  actionResultSchema,
  paginationQuerySchema,
  publishSiteRequestSchema,
  rollbackSiteRequestSchema,
  siteSnapshotSchema,
  siteVersionListSchema,
  type SiteVersion,
} from '@marketing-os/contracts';
import { NotFoundError, getContext } from '@marketing-os/core';
import type { TenantClient } from '@marketing-os/db';
import type { LiveDomain, SitePage, WebsiteModule } from '@marketing-os/gateway';
import type { DomainChecks } from '@marketing-os/connector-vercel';
import type { SitesPublishedStorage } from '@marketing-os/storage';
import type { RequestHandler, Response } from 'express';
import { z } from 'zod';
import { parseInput, sendJson } from '../../http.js';
import type { RouteDependencies } from '../../routes/deps.js';
import { sitesPlatformDomain } from './store.js';

const idParam = z.uuid();

/** The free address's host: `{slug}.{platform domain}`. */
export const freeHostOf = (slug: string) => `${slug}.${sitesPlatformDomain()}`;

const FREE_ADDRESS_LABEL = 'Your free address';

async function visiblePages(
  db: Pick<TenantClient, 'sitePage'>,
  siteId: string,
): Promise<SitePage[]> {
  const pages = await db.sitePage.findMany({
    where: { siteId, hidden: false },
    select: { path: true, title: true },
    orderBy: { path: 'asc' },
  });
  return pages;
}

/** The pages of a published version, from its snapshot. Null when it cannot be read. */
async function snapshotPages(
  sites: SitesPublishedStorage,
  siteId: string,
  number: number,
): Promise<SitePage[] | null> {
  const bytes = await sites.getSnapshot(siteId, number);
  if (bytes === null) return null;
  const parsed = siteSnapshotSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
  return parsed.success ? parsed.data.pages.map(({ path, title }) => ({ path, title })) : null;
}

const modeLabelOf = (mode: string) =>
  DOMAIN_MODE_OPTIONS.find((option) => option.value === mode)?.label ?? mode;

/** The free address and the site's live domains, as the person who decides sees them. */
async function liveDomains(
  db: Pick<TenantClient, 'siteDomain'>,
  site: { id: string; slug: string },
): Promise<LiveDomain[]> {
  const rows = await db.siteDomain.findMany({
    where: { siteId: site.id, live: 'live' },
    orderBy: { domain: 'asc' },
  });
  return [
    { domain: freeHostOf(site.slug), modeLabel: FREE_ADDRESS_LABEL, originAddress: null },
    ...rows.map((row) => ({
      domain: row.domain,
      modeLabel: modeLabelOf(row.mode),
      originAddress: row.mode === 'folder_proxy' ? row.originHost : null,
    })),
  ];
}

/**
 * What the gateway needs to decide on a publish or a domain (D33). Runs in the current business's context. `checks`: the
 * client's own server of a mode 2 domain is looked up again when it goes live (D3); without it that domain is not ready.
 */
export function createWebsiteModule(deps: {
  sites: SitesPublishedStorage;
  checks?: DomainChecks;
}): WebsiteModule {
  return {
    async sitePublishFacts({ siteId, rollbackToVersionId }) {
      const db = getContext().db;
      const site = await db.site.findFirst({ where: { id: siteId, deletedAt: null } });
      if (site === null) return null;
      const versions = await db.siteVersion.count({ where: { siteId } });
      const facts = {
        siteName: site.name,
        publishedBefore: versions > 0,
        draftVersion: site.draftVersion,
        domains: await liveDomains(db, site),
      };
      if (rollbackToVersionId === undefined) {
        return { ...facts, pages: await visiblePages(db, siteId) };
      }
      const version = await db.siteVersion.findFirst({
        where: { id: rollbackToVersionId, siteId },
      });
      if (version === null) return { ...facts, pages: [], rollbackToNumber: null };
      const pages = await snapshotPages(deps.sites, siteId, version.number);
      return {
        ...facts,
        pages: pages ?? [],
        rollbackToNumber: pages === null ? null : version.number,
      };
    },
    async domainGoLiveFacts({ domainId }) {
      const db = getContext().db;
      const row = await db.siteDomain.findFirst({ where: { id: domainId } });
      if (row === null) return null;
      const site = await db.site.findFirst({ where: { id: row.siteId, deletedAt: null } });
      if (site === null) return null;
      const live =
        site.liveVersionId === null
          ? null
          : await db.siteVersion.findFirst({ where: { id: site.liveVersionId } });
      const pages = live === null ? [] : await snapshotPages(deps.sites, site.id, live.number);
      // A waiting change of a live domain is what goes live (D5).
      const mode = row.pendingMode ?? row.mode;
      const originHost = row.pendingMode === null ? row.originHost : row.pendingOriginHost;
      let notReadyReason = domainNotReadyReason({ ...row, mode });
      if (notReadyReason === null && mode === 'folder_proxy') {
        const origin =
          originHost === null || deps.checks === undefined
            ? 'not_found'
            : await deps.checks.checkOrigin(originHost);
        if (origin !== 'public') {
          notReadyReason = domainNotReadyReason({ mode, verification: 'failed', ssl: row.ssl });
        }
      }
      return {
        domain: row.domain,
        modeLabel: modeLabelOf(mode),
        originAddress: mode === 'folder_proxy' ? originHost : null,
        siteId: site.id,
        siteName: site.name,
        publishedVersion: live?.number ?? null,
        pages: pages ?? [],
        notReadyReason,
      };
    },
    async onApprovalRequested(tx, action, { approvalId }) {
      if (action.type === DOMAIN_GO_LIVE_ACTION) {
        await tx.siteDomain.updateMany({
          where: { id: action.input.domainId, live: { not: 'live' } },
          data: { live: 'waiting_approval', approvalId },
        });
        return;
      }
      await tx.site.updateMany({
        where: { id: action.input.siteId },
        data: {
          publishState: 'waiting_approval',
          publishApprovalId: approvalId,
          publishFailure: null,
        },
      });
    },
    async onQueued(tx, action) {
      if (action.type === DOMAIN_GO_LIVE_ACTION) {
        await tx.siteDomain.updateMany({
          where: { id: action.input.domainId, live: { not: 'live' } },
          data: { live: 'going_live' },
        });
        return;
      }
      await tx.site.updateMany({
        where: { id: action.input.siteId },
        data: { publishState: 'queued', publishFailure: null },
      });
    },
  };
}

export async function sendActionResult(
  deps: Pick<RouteDependencies, 'approvals'>,
  res: Response,
  result: Awaited<ReturnType<RouteDependencies['gateway']['execute']>>,
) {
  if (result.outcome === 'queued') {
    sendJson(res, actionResultSchema, result, 202);
    return;
  }
  const approval = await deps.approvals.get(result.approvalId);
  sendJson(res, actionResultSchema, { outcome: 'pending_approval', approval }, 202);
}

async function siteOrNotFound(siteId: string) {
  const site = await getContext().db.site.findFirst({ where: { id: siteId, deletedAt: null } });
  if (site === null) throw new NotFoundError();
  return site;
}

/** POST …/sites/{siteId}/publish (drafts.write, Idempotency-Key). */
export function publishSiteHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    await siteOrNotFound(siteId);
    const body = parseInput(publishSiteRequestSchema, req.body);
    const result = await deps.gateway.execute({
      type: SITE_PUBLISH_ACTION,
      input: { siteId, draftVersion: body.draftVersion },
      confirm: body.confirm,
      summaryVersion: body.summaryVersion,
    });
    await sendActionResult(deps, res, result);
  };
}

/** POST …/sites/{siteId}/versions/{versionId}/rollback (drafts.write, Idempotency-Key). */
export function rollbackSiteHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    const versionId = parseInput(idParam, req.params.versionId);
    await siteOrNotFound(siteId);
    const version = await getContext().db.siteVersion.findFirst({
      where: { id: versionId, siteId },
    });
    if (version === null) throw new NotFoundError();
    const body = parseInput(rollbackSiteRequestSchema, req.body ?? {});
    const result = await deps.gateway.execute({
      type: SITE_PUBLISH_ACTION,
      input: { siteId, rollbackToVersionId: versionId },
      confirm: body.confirm,
      summaryVersion: body.summaryVersion,
    });
    await sendActionResult(deps, res, result);
  };
}

/** GET …/sites/{siteId}/versions: newest first. */
export const listVersionsHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const query = parseInput(paginationQuerySchema, req.query);
  const site = await siteOrNotFound(siteId);
  const db = getContext().db;
  const rows = await db.siteVersion.findMany({
    where: { siteId },
    orderBy: { number: 'desc' },
    take: query.limit + 1,
    ...(query.cursor === undefined ? {} : { cursor: { id: query.cursor }, skip: 1 }),
  });
  const page = rows.slice(0, query.limit);
  const data: SiteVersion[] = page.map((row) => ({
    id: row.id,
    number: row.number,
    kind: row.kind,
    rolledBackFrom: row.rolledBackFrom,
    draftVersion: row.draftVersion,
    contentHash: row.contentHash,
    pageCount: row.pageCount,
    publishedBy: {
      kind: row.publishedByKind === 'ai' ? 'ai' : 'member',
      userId: row.publishedByUserId,
      name: null,
    },
    approvalId: row.approvalId,
    publishedAt: row.publishedAt.toISOString(),
    live: site.liveVersionId === row.id,
  }));
  sendJson(res, siteVersionListSchema, {
    data,
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  });
};
