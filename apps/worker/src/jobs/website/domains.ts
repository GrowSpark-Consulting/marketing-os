/**
 * The website's domain jobs (Week 4 plan day 26; contracts modules/website/domains.ts; D36, D38):
 *
 * - `domain.go_live` (gateway's job type, D33): after a confirmation or an approval. The address was claimed for this
 *   business when it was queued (gateway); here it becomes live (D38), a waiting change is applied (D5), and the host map
 *   entries are written last. Mode 2's own server is looked up once more first (D3): not public, nothing goes live.
 * - `domain.check`: the hidden repeating check of a business's domains (rule 8, scheduled_tasks). Every 5 minutes while a
 *   new domain is not ready (hourly after two days), every 6 hours once they all are; it ends when the business has none.
 *   A live mode 2 domain whose server stops being public loses its origin on the host map at once (only `/blog` and
 *   `/offers` are served), and gets it back when the server is public again.
 * - `site.hosts`: writes a site's entries again. `site.offline` and the eraser: every host of the business leaves the map.
 */
import { DOMAIN_GO_LIVE_ACTION, domainNotReadyReason } from '@marketing-os/contracts';
import {
  checkDomainState,
  onVercel,
  type DomainChecks,
  type VercelDomains,
} from '@marketing-os/connector-vercel';
import { AppError, NotFoundError, getContext, recordActivity } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import {
  claimDomain,
  domainGoLiveJob,
  markDomainLive,
  type BusinessEraser,
} from '@marketing-os/gateway';
import {
  defineJob,
  domainCheckJob,
  queueTaskRun,
  siteHostsJob,
  siteOfflineJob,
  taskRunJobId,
} from '@marketing-os/queue';
import type { SitesPublishedStorage } from '@marketing-os/storage';
import { allHostsOfBusiness, siteHostEntries, writeHostEntries } from './hosts.js';

export interface DomainJobDependencies {
  sites: SitesPublishedStorage;
  checks: DomainChecks;
  /** Null: no Vercel token on this deployment. */
  vercel: VercelDomains | null;
  platformDomain: string;
  now?: () => Date;
}

export const CHECK_INTERVALS = Object.freeze({
  /** A domain that is not ready yet, in its first two days. */
  waitingMs: 5 * 60 * 1000,
  /** Not ready after two days: people rarely fix DNS within the hour by then. */
  slowWaitingMs: 60 * 60 * 1000,
  /** Every domain is ready or live. */
  readyMs: 6 * 60 * 60 * 1000,
  slowAfterMs: 2 * 24 * 60 * 60 * 1000,
});

const domainEntity = (id: string) => ({ type: 'site_domain', id });

async function writeSite(deps: DomainJobDependencies, siteId: string, at: Date): Promise<void> {
  const db = getContext().db;
  await writeHostEntries(deps.sites, await siteHostEntries(db, siteId, deps.platformDomain, at));
}

// ---- domain.go_live -------------------------------------------------------------------------------------------------

export function domainGoLiveHandler(deps: DomainJobDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    domainGoLiveJob,
    async ({ payload, ctx, willRetry }): Promise<{ live: boolean }> => {
      const db = ctx.db;
      const row = await db.siteDomain.findFirst({ where: { id: payload.domainId } });
      if (row === null) return { live: false };
      const notLive = (verification?: 'failed') =>
        db.siteDomain.updateMany({
          where: { id: row.id, live: { in: ['waiting_approval', 'going_live'] } },
          data: {
            live: 'not_live',
            approvalId: null,
            ...(verification === undefined ? {} : { verification }),
          },
        });
      const site = await db.site.findFirst({ where: { id: row.siteId, deletedAt: null } });
      if (site === null || site.liveVersionId === null) {
        await notLive();
        return { live: false };
      }
      const mode = row.pendingMode ?? row.mode;
      const originHost = row.pendingMode === null ? row.originHost : row.pendingOriginHost;
      try {
        if (mode === 'folder_proxy') {
          const origin =
            originHost === null ? 'not_found' : await deps.checks.checkOrigin(originHost);
          if (origin !== 'public') {
            await notLive('failed');
            await recordActivity('domain.go_live_refused', domainEntity(row.id), null, {
              reason: 'origin_not_public',
            });
            return { live: false };
          }
        }
        const at = now();
        await db.$transaction(async (tx) => {
          // Already ours since the request (gateway); again here in case it was released meanwhile.
          await claimDomain(ctx, row.domain, site.id, tx);
          await markDomainLive(ctx, row.domain, tx);
          await tx.siteDomain.updateMany({
            where: { id: row.id },
            data: {
              mode,
              originHost,
              pendingMode: null,
              pendingOriginHost: null,
              live: 'live',
              liveAt: row.liveAt ?? at,
              approvalId: null,
            },
          });
          await recordActivity(
            'domain.went_live',
            domainEntity(row.id),
            null,
            { siteId: site.id, mode, action: DOMAIN_GO_LIVE_ACTION },
            tx,
          );
        });
        await writeSite(deps, site.id, at);
        return { live: true };
      } catch (error) {
        if (error instanceof NotFoundError) {
          await notLive();
          return { live: false };
        }
        if (error instanceof AppError && error.status === 409) {
          // domain_taken: another business has the address (D38), never which one.
          await notLive();
          return { live: false };
        }
        if (!willRetry(error)) await notLive();
        throw error;
      }
    },
    ({ payload, ctx }) =>
      ctx.db.siteDomain.updateMany({
        where: { id: payload.domainId, live: { in: ['waiting_approval', 'going_live'] } },
        data: { live: 'not_live', approvalId: null },
      }),
  );
}

// ---- domain.check ---------------------------------------------------------------------------------------------------

/** Sets the running task back in line for `runAt` with a new job (rule 8). False when it no longer runs. */
export async function repeatTask(
  tx: TenantTransaction,
  taskId: string,
  runAt: Date,
): Promise<boolean> {
  const task = await tx.scheduledTask.findFirst({
    where: { id: taskId, status: 'running' },
    select: { id: true, kind: true, payload: true },
  });
  if (task === null) return false;
  const jobId = taskRunJobId(task.id);
  const moved = await tx.scheduledTask.updateMany({
    where: { id: task.id, status: 'running' },
    data: {
      status: 'scheduled',
      runAt,
      nextRunAt: runAt,
      queueJobId: jobId,
      lastResult: 'succeeded',
      failureReason: null,
    },
  });
  if (moved.count === 0) return false;
  await queueTaskRun(tx, task, runAt, jobId);
  return true;
}

export function domainCheckHandler(deps: DomainJobDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    domainCheckJob,
    async ({ payload, ctx }): Promise<{ checked: number; nextRunAt: string | null }> => {
      const db = ctx.db;
      const rows = await db.siteDomain.findMany({ orderBy: { createdAt: 'asc' } });
      let checked = 0;
      let waiting = false;
      let slow = true;
      const sitesToWrite = new Set<string>();
      for (const row of rows) {
        let state;
        try {
          state = await checkDomainState(
            { vercel: deps.vercel, checks: deps.checks, platformDomain: deps.platformDomain },
            row,
          );
        } catch {
          // Vercel or DNS is down for this one: it keeps its state and is checked next time.
          waiting = waiting || row.live !== 'live';
          continue;
        }
        checked += 1;
        await db.siteDomain.updateMany({
          where: { id: row.id },
          data: {
            verification: state.verification,
            ssl: state.ssl,
            dnsRecords: state.dnsRecords as object[],
            lastCheckedAt: now(),
          },
        });
        if (
          row.live === 'live' &&
          row.mode === 'folder_proxy' &&
          (state.verification === 'failed') !== (row.verification === 'failed')
        ) {
          sitesToWrite.add(row.siteId);
          await recordActivity(
            state.verification === 'failed' ? 'domain.origin_blocked' : 'domain.origin_restored',
            domainEntity(row.id),
            null,
            { siteId: row.siteId },
          );
        }
        if (row.live !== 'live' && domainNotReadyReason({ ...row, ...state }) !== null) {
          waiting = true;
          if (now().getTime() - row.createdAt.getTime() < CHECK_INTERVALS.slowAfterMs) slow = false;
        }
      }
      for (const siteId of sitesToWrite) await writeSite(deps, siteId, now());

      const nextIn =
        rows.length === 0
          ? null
          : waiting
            ? slow
              ? CHECK_INTERVALS.slowWaitingMs
              : CHECK_INTERVALS.waitingMs
            : CHECK_INTERVALS.readyMs;
      const taskId = payload.scheduledTaskId;
      if (nextIn === null || taskId === undefined) return { checked, nextRunAt: null };
      const runAt = new Date(now().getTime() + nextIn);
      await db.$transaction((tx) => repeatTask(tx, taskId, runAt));
      return { checked, nextRunAt: runAt.toISOString() };
    },
  );
}

// ---- site.hosts, site.offline, the eraser ---------------------------------------------------------------------------

export function siteHostsHandler(deps: DomainJobDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(siteHostsJob, async ({ payload }) => {
    await writeSite(deps, payload.siteId, now());
    return { siteId: payload.siteId };
  });
}

/** Every host of the business off the map. Safe to repeat. */
async function takeOffline(deps: DomainJobDependencies): Promise<number> {
  const hosts = await allHostsOfBusiness(getContext().db, deps.platformDomain);
  for (const host of hosts) await deps.sites.deleteHost(host);
  return hosts.length;
}

export function siteOfflineHandler(deps: DomainJobDependencies) {
  return defineJob(siteOfflineJob, async () => ({ hosts: await takeOffline(deps) }));
}

/**
 * The website's eraser (D36; docs/api/business-deletion.md section 2): its sites leave the host map and its domains leave
 * our Vercel project. The rows stay until the data goes; the addresses were released with the lock (D38).
 */
export function websiteBusinessEraser(deps: DomainJobDependencies): BusinessEraser {
  return {
    module: 'website',
    async stop() {
      await takeOffline(deps);
      if (deps.vercel !== null) {
        const vercel = deps.vercel;
        const rows = await getContext().db.siteDomain.findMany({
          select: { domain: true, mode: true },
        });
        for (const row of rows) {
          if (!onVercel(row.mode)) continue;
          const added = await vercel.getDomain(row.domain);
          await vercel.removeDomain(row.domain);
          if (added !== null && added.name === added.apexName) {
            await vercel.removeDomain(`www.${row.domain}`);
          }
        }
      }
      return 'done';
    },
  };
}
