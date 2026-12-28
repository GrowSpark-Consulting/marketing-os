/**
 * How a job holds the one campaign it works on (days 19 and 20; D29): the campaign names the job
 * (`job_id`), and that job's run holds a lease it renews before every call to Meta. Whoever gives the
 * campaign to another job takes the lease away; the old run then stops at its next step.
 */
import { randomUUID } from 'node:crypto';
import { getContext, type Logger } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction } from '@marketing-os/queue';
import { loadCampaign, type CampaignRow } from './campaign-store.js';
import type { metaCampaignPublishJob } from './jobs.js';

/** How long a job holds the campaign without a sign of life. Longer than any one call to Meta. */
export const CAMPAIGN_LEASE_MS = 2 * 60 * 1000;

/** Another job took over: this one leaves everything as it is. */
export class Superseded extends Error {}

export interface CampaignRun {
  /** The job the campaign names; for a second look, the job it is for. */
  jobId: string;
  willRetry: (error: unknown) => boolean;
  logger: Logger;
}

export interface Hold {
  id: string;
  jobId: string;
  token: string;
}

type CampaignUpdate = Parameters<TenantTransaction['campaign']['updateMany']>[0];
export type CampaignData = CampaignUpdate['data'];

export const letGo = { leaseToken: null, leaseUntil: null } as const;

export function createHolds(now: () => Date) {
  const from = (ms: number) => new Date(now().getTime() + ms);
  /** Renews the lease and writes `data`; throws when another job has the campaign now. */
  async function keep(
    hold: Hold,
    data: CampaignData = {},
    tx: Pick<TenantTransaction, 'campaign'> = getContext().db,
    leaseMs = CAMPAIGN_LEASE_MS,
  ): Promise<void> {
    const kept = await tx.campaign.updateMany({
      where: { id: hold.id, jobId: hold.jobId, leaseToken: hold.token },
      data: { leaseUntil: from(leaseMs), ...data },
    });
    if (kept.count !== 1) throw new Superseded();
  }

  /** Takes the campaign that names this job. Held by another run of the same job: a second look later. */
  async function take(
    jobId: string,
    where: NonNullable<CampaignUpdate['where']>,
    /** The job to look again with: the campaign jobs all carry the same. */
    again: typeof metaCampaignPublishJob,
  ): Promise<Hold | { outcome: 'not_current' | 'held' }> {
    const ctx = getContext();
    const row = await ctx.db.campaign.findFirst({
      where: { ...where, jobId },
      select: { id: true, leaseUntil: true },
    });
    if (row === null) return { outcome: 'not_current' };
    const token = randomUUID();
    const at = now();
    const taken = await ctx.db.campaign.updateMany({
      where: { id: row.id, jobId, OR: [{ leaseUntil: null }, { leaseUntil: { lt: at } }] },
      data: { leaseToken: token, leaseUntil: from(CAMPAIGN_LEASE_MS) },
    });
    if (taken.count === 1) return { id: row.id, jobId, token };
    await enqueueInTransaction(
      ctx.db,
      again,
      {
        businessId: ctx.requireBusinessId(),
        correlationId: ctx.correlationId,
        ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
        forJobId: jobId,
      },
      { runAt: new Date((row.leaseUntil ?? at).getTime() + 5000) },
    );
    return { outcome: 'held' };
  }

  async function current(hold: Hold): Promise<CampaignRow> {
    const row = await loadCampaign(hold.id);
    if (row === null) throw new Superseded();
    return row;
  }

  return { keep, take, current };
}
