/**
 * Website module, day 26 (Week 4 plan; contracts modules/website/domains.ts; D23 of that plan; review D1 to D6; D38): a
 * business's own domains for its site.
 *
 * - Adding a domain puts it on our `sites` Vercel project (all modes but the rewrite rule), checks it once and shows the
 *   records to set. A hidden repeating task (`domain.check`, scheduled_tasks) checks again every few minutes until it is
 *   ready; `check` does it at once.
 * - The address is claimed for this business (D38) only when it goes live, through the gateway (`domain.go_live`): an
 *   Owner or Admin confirms the summary, an Editor's and the AI's wait in the Approvals inbox.
 * - Mode 2's own server must be a public address when added, changed and put live (D2, D3).
 * - Changing a live domain waits as a change and goes live the same way (D5). Moving a live domain to or from a rewrite
 *   rule is refused: the client's DNS or server has to change first, so it is removed and added again.
 * - Removing a domain takes it off the host map at once, gives the address up and removes it from Vercel.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  addDomainRequestSchema,
  DOMAIN_GO_LIVE_ACTION,
  DOMAIN_MODE_OPTIONS,
  domainGoLiveRequestSchema,
  dnsRecordSchema,
  domainNotReadyReason,
  domainRewriteRules,
  ORIGIN_NOT_PUBLIC_REASON,
  RECOMMENDED_DOMAIN_MODES,
  siteDomainListSchema,
  siteDomainSchema,
  updateDomainRequestSchema,
  type DomainMode,
  type SiteDomain,
} from '@marketing-os/contracts';
import {
  checkDomainState,
  onVercel,
  rewriteHostFor,
  vercelMissing,
  type DomainChecks,
  type DomainState,
  type VercelDomains,
} from '@marketing-os/connector-vercel';
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
  getContext,
  readStoredBrainFields,
  recordActivity,
} from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { releaseDomain } from '@marketing-os/gateway';
import {
  domainCheckJob,
  enqueueInTransaction,
  scheduleTask,
  siteHostsJob,
} from '@marketing-os/queue';
import type { SitesPublishedStorage } from '@marketing-os/storage';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { parseInput, sendJson, sendNoContent } from '../../http.js';
import type { RouteDependencies } from '../../routes/deps.js';
import { sendActionResult } from './publishing.js';
import { sitesPlatformDomain } from './store.js';

export interface WebsiteDomainDependencies {
  /** Null: no Vercel token on this deployment; adding or checking a domain that needs Vercel answers 503. */
  vercel: VercelDomains | null;
  checks: DomainChecks;
  /** To take a removed domain off the host map at once. */
  sites: Pick<SitesPublishedStorage, 'deleteHost'>;
  now?: () => Date;
}

/** At most this many domains per site. */
export const DOMAINS_PER_SITE = 10;
/** The first repeating check, after adding a domain. */
const FIRST_CHECK_AFTER_MS = 2 * 60 * 1000;

const idParam = z.uuid();
const dnsRecords = z.array(dnsRecordSchema);

type DomainRow = NonNullable<Awaited<ReturnType<TenantTransaction['siteDomain']['findFirst']>>>;

const modeLabel = (mode: DomainMode) =>
  DOMAIN_MODE_OPTIONS.find((option) => option.value === mode)?.label ?? mode;

export function toSiteDomain(row: DomainRow, platformDomain = sitesPlatformDomain()): SiteDomain {
  const records = dnsRecords.safeParse(row.dnsRecords);
  return {
    id: row.id,
    siteId: row.siteId,
    domain: row.domain,
    mode: row.mode,
    modeLabel: modeLabel(row.mode),
    originHost: row.originHost,
    verification: row.verification,
    ssl: row.ssl,
    live: row.live,
    approvalId: row.approvalId,
    dnsRecords: records.success ? records.data : [],
    rewriteRules:
      row.mode === 'folder_rewrite'
        ? domainRewriteRules(rewriteHostFor(row.domain, platformDomain))
        : [],
    notReadyReason: domainNotReadyReason(row),
    pendingChange:
      row.pendingMode === null
        ? null
        : { mode: row.pendingMode, originHost: row.pendingOriginHost },
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    liveAt: row.liveAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function unavailable(deps: RouteDependencies): WebsiteDomainDependencies {
  if (deps.websiteDomains === undefined) throw vercelMissing();
  return deps.websiteDomains;
}

async function siteOrNotFound(siteId: string) {
  const site = await getContext().db.site.findFirst({ where: { id: siteId, deletedAt: null } });
  if (site === null) throw new NotFoundError();
  return site;
}

async function domainOrNotFound(siteId: string, domainId: string): Promise<DomainRow> {
  const row = await getContext().db.siteDomain.findFirst({ where: { id: domainId, siteId } });
  if (row === null) throw new NotFoundError();
  return row;
}

function originNotPublic(): ValidationError {
  const message =
    'The address of your own server must be a public address on the internet, not a private or internal one.';
  return new ValidationError(message, {
    details: {
      reason: ORIGIN_NOT_PUBLIC_REASON,
      issues: [{ path: ['originHost'], code: ORIGIN_NOT_PUBLIC_REASON, message }],
    },
  });
}

/** Refuses our own addresses and an origin that is the domain itself or not public (D2, D6). */
async function checkAddresses(
  checks: DomainChecks,
  domain: string,
  mode: DomainMode,
  originHost: string | null,
): Promise<void> {
  const platform = sitesPlatformDomain();
  for (const host of [domain, originHost]) {
    if (host !== null && (host === platform || host.endsWith(`.${platform}`))) {
      throw new ValidationError('This is a Marketing OS address. Use your own domain.', {
        details: {
          issues: [{ path: ['domain'], code: 'platform_domain', message: 'Use your own domain.' }],
        },
      });
    }
  }
  if (mode !== 'folder_proxy' || originHost === null) return;
  if (originHost === domain) {
    throw new ValidationError(
      'Your own server needs an address of its own, such as origin.abc.com.',
      {
        details: {
          issues: [
            { path: ['originHost'], code: 'same_as_domain', message: 'Use another address.' },
          ],
        },
      },
    );
  }
  if ((await checks.checkOrigin(originHost)) !== 'public') throw originNotPublic();
}

/** The hidden repeating check of the business's domains, unless it already waits or runs (rule 8). */
async function ensureDomainCheck(tx: TenantTransaction, from: Date): Promise<void> {
  const waiting = await tx.scheduledTask.findFirst({
    where: { kind: domainCheckJob.name, hidden: true, status: { in: ['scheduled', 'running'] } },
    select: { id: true },
  });
  if (waiting !== null) return;
  const ctx = getContext();
  await scheduleTask(
    tx,
    domainCheckJob,
    { businessId: ctx.requireBusinessId(), correlationId: ctx.correlationId },
    {
      runAt: new Date(from.getTime() + FIRST_CHECK_AFTER_MS),
      module: 'website',
      title: 'Check website domains and their security certificates',
      hidden: true,
    },
  );
}

const stateData = (state: DomainState, at: Date) => ({
  verification: state.verification,
  ssl: state.ssl,
  dnsRecords: state.dnsRecords as object[],
  lastCheckedAt: at,
});

const domainEntity = (id: string) => ({ type: 'site_domain', id });

// ---- Routes ---------------------------------------------------------------------------------------------------------

/** GET …/sites/{siteId}/domains: the site's domains, and the modes to offer first for the scanned site platform. */
export const listDomainsHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  await siteOrNotFound(siteId);
  const db = getContext().db;
  const rows = await db.siteDomain.findMany({ where: { siteId }, orderBy: { createdAt: 'asc' } });
  const brain = await db.businessBrain.findFirst({ select: { fields: true } });
  const platform = readStoredBrainFields(brain?.fields)['website.platform']?.value;
  const recommended =
    typeof platform === 'string' && platform in RECOMMENDED_DOMAIN_MODES
      ? RECOMMENDED_DOMAIN_MODES[platform as keyof typeof RECOMMENDED_DOMAIN_MODES]
      : RECOMMENDED_DOMAIN_MODES.none;
  sendJson(res, siteDomainListSchema, {
    data: rows.map((row) => toSiteDomain(row)),
    nextCursor: null,
    recommendedModes: [...recommended],
  });
};

/** GET …/sites/{siteId}/domains/{domainId}. */
export const getDomainHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const domainId = parseInput(idParam, req.params.domainId);
  await siteOrNotFound(siteId);
  sendJson(res, siteDomainSchema, toSiteDomain(await domainOrNotFound(siteId, domainId)));
};

/** POST …/sites/{siteId}/domains (business.settings, Idempotency-Key): 201 with the records to set. */
export function addDomainHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    await siteOrNotFound(siteId);
    const body = parseInput(addDomainRequestSchema, req.body);
    const domains = unavailable(deps);
    const now = domains.now ?? (() => new Date());
    const db = getContext().db;
    const existing = await db.siteDomain.findFirst({ where: { domain: body.domain } });
    if (existing !== null) {
      throw new ConflictError('This domain is already connected to one of your websites.', {
        details: { reason: 'domain_exists' },
      });
    }
    if ((await db.siteDomain.count({ where: { siteId } })) >= DOMAINS_PER_SITE) {
      throw new ValidationError(`A website can have at most ${String(DOMAINS_PER_SITE)} domains.`);
    }
    await checkAddresses(domains.checks, body.domain, body.mode, body.originHost);
    if (onVercel(body.mode)) {
      if (domains.vercel === null) throw vercelMissing();
      // 409 domain_taken when Vercel has it on another project.
      await domains.vercel.addDomain(body.domain);
    }
    const state = await checkDomainState(
      { vercel: domains.vercel, checks: domains.checks, platformDomain: sitesPlatformDomain() },
      body,
    );
    const at = now();
    const row = await db.$transaction(async (tx) => {
      const created = await tx.siteDomain.create({
        data: {
          id: randomUUIDv7(),
          businessId: getContext().requireBusinessId(),
          siteId,
          domain: body.domain,
          mode: body.mode,
          originHost: body.originHost,
          ...stateData(state, at),
        },
      });
      await ensureDomainCheck(tx, at);
      await recordActivity(
        'domain.added',
        domainEntity(created.id),
        null,
        { siteId, mode: body.mode },
        tx,
      );
      return created;
    });
    sendJson(res, siteDomainSchema, toSiteDomain(row), 201);
  };
}

/** PATCH …/sites/{siteId}/domains/{domainId} (business.settings): another mode or origin. */
export function updateDomainHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    const domainId = parseInput(idParam, req.params.domainId);
    await siteOrNotFound(siteId);
    const row = await domainOrNotFound(siteId, domainId);
    const body = parseInput(updateDomainRequestSchema, req.body);
    const domains = unavailable(deps);
    const now = domains.now ?? (() => new Date());
    await checkAddresses(domains.checks, row.domain, body.mode, body.originHost);
    const db = getContext().db;

    if (row.live !== 'not_live') {
      if (onVercel(row.mode) !== onVercel(body.mode)) {
        throw new ValidationError(
          'A live domain cannot move to or from a rewrite rule. Remove it, then add it again with the new set-up.',
        );
      }
      const same = row.mode === body.mode && row.originHost === body.originHost;
      const updated = await db.$transaction(async (tx) => {
        await tx.siteDomain.updateMany({
          where: { id: row.id },
          data: same
            ? { pendingMode: null, pendingOriginHost: null }
            : { pendingMode: body.mode, pendingOriginHost: body.originHost },
        });
        await recordActivity(
          'domain.change_requested',
          domainEntity(row.id),
          null,
          { mode: body.mode },
          tx,
        );
        return domainOrNotFound(siteId, domainId);
      });
      sendJson(res, siteDomainSchema, toSiteDomain(updated));
      return;
    }

    if (onVercel(body.mode) && !onVercel(row.mode)) {
      if (domains.vercel === null) throw vercelMissing();
      await domains.vercel.addDomain(row.domain);
    }
    if (!onVercel(body.mode) && onVercel(row.mode) && domains.vercel !== null) {
      await removeFromVercel(domains.vercel, row.domain);
    }
    const state = await checkDomainState(
      { vercel: domains.vercel, checks: domains.checks, platformDomain: sitesPlatformDomain() },
      { domain: row.domain, mode: body.mode, originHost: body.originHost },
    );
    await db.$transaction(async (tx) => {
      await tx.siteDomain.updateMany({
        where: { id: row.id },
        data: { mode: body.mode, originHost: body.originHost, ...stateData(state, now()) },
      });
      await recordActivity('domain.changed', domainEntity(row.id), null, { mode: body.mode }, tx);
    });
    sendJson(res, siteDomainSchema, toSiteDomain(await domainOrNotFound(siteId, domainId)));
  };
}

/** POST …/sites/{siteId}/domains/{domainId}/check (drafts.write): checks DNS, the certificate and the origin now. */
export function checkDomainHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    const domainId = parseInput(idParam, req.params.domainId);
    await siteOrNotFound(siteId);
    const row = await domainOrNotFound(siteId, domainId);
    const domains = unavailable(deps);
    const now = domains.now ?? (() => new Date());
    const state = await checkDomainState(
      { vercel: domains.vercel, checks: domains.checks, platformDomain: sitesPlatformDomain() },
      row,
    );
    const db = getContext().db;
    await db.siteDomain.updateMany({ where: { id: row.id }, data: stateData(state, now()) });
    sendJson(res, siteDomainSchema, toSiteDomain(await domainOrNotFound(siteId, domainId)));
  };
}

/** POST …/sites/{siteId}/domains/{domainId}/go-live (drafts.write, Idempotency-Key): through the gateway. */
export function goLiveDomainHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    const domainId = parseInput(idParam, req.params.domainId);
    await siteOrNotFound(siteId);
    await domainOrNotFound(siteId, domainId);
    const body = parseInput(domainGoLiveRequestSchema, req.body ?? {});
    const result = await deps.gateway.execute({
      type: DOMAIN_GO_LIVE_ACTION,
      input: { domainId },
      confirm: body.confirm,
      summaryVersion: body.summaryVersion,
    });
    await sendActionResult(deps, res, result);
  };
}

async function removeFromVercel(vercel: VercelDomains, domain: string): Promise<void> {
  const added = await vercel.getDomain(domain);
  await vercel.removeDomain(domain);
  if (added !== null && added.name === added.apexName) await vercel.removeDomain(`www.${domain}`);
}

/**
 * DELETE …/sites/{siteId}/domains/{domainId} (business.settings): off the host map first, then the address is given up and
 * the row removed in one transaction (the site's other entries are written again for their canonical address), and last
 * it leaves Vercel. Safe to repeat until the row is gone.
 */
export function deleteDomainHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    const domainId = parseInput(idParam, req.params.domainId);
    await siteOrNotFound(siteId);
    const row = await domainOrNotFound(siteId, domainId);
    const domains = unavailable(deps);
    const platform = sitesPlatformDomain();
    const host = row.mode === 'folder_rewrite' ? rewriteHostFor(row.domain, platform) : row.domain;
    try {
      await domains.sites.deleteHost(host);
    } catch (error) {
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
    const ctx = getContext();
    await ctx.db.$transaction(async (tx) => {
      await releaseDomain(ctx, row.domain, tx);
      await tx.siteDomain.deleteMany({ where: { id: row.id } });
      if (row.live === 'live') {
        await enqueueInTransaction(tx, siteHostsJob, {
          businessId: ctx.requireBusinessId(),
          correlationId: ctx.correlationId,
          siteId,
        });
      }
      await recordActivity('domain.removed', domainEntity(row.id), null, { siteId }, tx);
    });
    if (onVercel(row.mode) && domains.vercel !== null) {
      // The address is ours no more; a failure here leaves only an unused name on our Vercel project.
      await removeFromVercel(domains.vercel, row.domain).catch(() => undefined);
    }
    sendNoContent(res);
  };
}
