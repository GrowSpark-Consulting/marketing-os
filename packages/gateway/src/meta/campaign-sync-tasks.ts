/**
 * The hidden system tasks of day 20 (CLAUDE.md rule 8; D30), one row per business each, repeating in place
 * as the lead safety net does (lead-tasks.ts):
 *
 * - `meta.campaign_status_sync`: every 15 minutes while a campaign is switched on, every hour while there
 *   are only paused ones (somebody may switch one on in Ads Manager).
 * - `meta.insights_sync`: every hour, today's numbers.
 * - `meta.insights_resync`: every night at 03:00 of the business, the last 7 days, which Meta still corrects.
 * - `meta.no_leads_check` (day 23): every hour, whether a Page stopped bringing leads (no-leads.ts).
 *
 * Started when a campaign is switched on. Each run also starts the others again if their chain was broken.
 */
import { getContext, zonedInstant } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { queueTaskRun, scheduleTask, taskRunJobId, type JobPayloadBase } from '@marketing-os/queue';
import { dayIn, daysBefore } from './ad-metrics.js';
import {
  metaCampaignStatusSyncJob,
  metaInsightsResyncJob,
  metaInsightsSyncJob,
  metaNoLeadsCheckJob,
} from './jobs.js';
import { hasOtherWaiting, repeatTask } from './lead-tasks.js';

const MINUTE = 60_000;
export const STATUS_SYNC_MS = 15 * MINUTE;
export const INSIGHTS_SYNC_MS = 60 * MINUTE;

const TASKS = {
  status: {
    job: metaCampaignStatusSyncJob,
    title: 'Read the status of your campaigns from Facebook',
    pattern: '*/15 * * * *',
  },
  insights: {
    job: metaInsightsSyncJob,
    title: 'Read today’s campaign numbers from Facebook',
    pattern: '0 * * * *',
  },
  resync: {
    job: metaInsightsResyncJob,
    title: 'Read the last 7 days of campaign numbers again',
    pattern: '0 3 * * *',
  },
  no_leads: {
    job: metaNoLeadsCheckJob,
    title: 'Check that your lead campaigns still bring leads',
    pattern: '0 * * * *',
  },
} as const;
export type SyncTask = keyof typeof TASKS;

/** The next 03:00 of the business, or another time at night. */
export async function nextNight(tx: TenantTransaction, from: Date, time = '03:00'): Promise<Date> {
  const business = await tx.business.findFirst({ select: { timezone: true } });
  const timezone = business?.timezone ?? 'UTC';
  const today = dayIn(from, timezone);
  const at = (day: string) => zonedInstant(`${day}T${time}`, timezone);
  return at(today) > from ? at(today) : at(daysBefore(today, -1));
}

async function nextRun(tx: TenantTransaction, task: SyncTask, from: Date): Promise<Date> {
  if (task === 'resync') return nextNight(tx, from);
  return new Date(from.getTime() + (task === 'status' ? STATUS_SYNC_MS : INSIGHTS_SYNC_MS));
}

/** Starts each of the tasks that is not waiting or running; one that waits for longer than usual comes sooner. */
export async function ensureCampaignSync(tx: TenantTransaction, from: Date): Promise<void> {
  const ctx = getContext();
  const base: JobPayloadBase = {
    businessId: ctx.requireBusinessId(),
    correlationId: ctx.correlationId,
  };
  for (const task of Object.keys(TASKS) as SyncTask[]) {
    const { job, title, pattern } = TASKS[task];
    const there = await tx.scheduledTask.findFirst({
      where: { kind: job.name, hidden: true, status: { in: ['scheduled', 'running'] } },
      select: { id: true, kind: true, payload: true, runAt: true, status: true },
    });
    const runAt = await nextRun(tx, task, from);
    if (there !== null) {
      if (there.status !== 'scheduled' || there.runAt.getTime() <= runAt.getTime()) continue;
      const jobId = taskRunJobId(there.id);
      const moved = await tx.scheduledTask.updateMany({
        where: { id: there.id, status: 'scheduled' },
        data: { runAt, nextRunAt: runAt, queueJobId: jobId },
      });
      if (moved.count === 1) await queueTaskRun(tx, there, runAt, jobId);
      continue;
    }
    const { taskId } = await scheduleTask(tx, job, base, {
      runAt,
      module: 'meta_ads',
      title,
      hidden: true,
    });
    await tx.scheduledTask.update({ where: { id: taskId }, data: { repeatPattern: pattern } });
  }
}

/** The running task again later; `afterMs`: another pause than usual. False: it ends here. */
export async function repeatSync(
  task: SyncTask,
  taskId: string | undefined,
  from: Date,
  afterMs?: number,
): Promise<boolean> {
  if (taskId === undefined) return false;
  return getContext().db.$transaction(async (tx) => {
    if (await hasOtherWaiting(tx, TASKS[task].job.name, taskId)) return false;
    const runAt =
      afterMs === undefined ? await nextRun(tx, task, from) : new Date(from.getTime() + afterMs);
    return repeatTask(tx, taskId, runAt);
  });
}
