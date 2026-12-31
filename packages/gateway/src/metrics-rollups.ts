/**
 * The daily numbers behind the main dashboard (Week 8; D45), `business_metrics_daily`:
 *
 * - Leads and customers: worked out in packages/db (metrics-rollup.ts), only the days a change made out of date. That happens
 *   with every new lead, before the dashboard is read, and every night for the last 7 days whether they changed or not.
 * - What the other modules report (`module.metrics_reported`, D46): stored as it is, the newest report of a day wins.
 *
 * Meta's numbers are a daily table of their own already (`ad_metrics_daily`) and are not copied.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  leadReceivedEventSchema,
  moduleMetricsReportedEventSchema,
  type LeadReceivedEvent,
  type ModuleMetrics,
  type ModuleMetricsReportedEvent,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { MetricsRollupStore, TenantTransaction } from '@marketing-os/db';
import {
  defineEventConsumer,
  defineJob,
  jobPayloadBaseSchema,
  jobType,
  publishModuleMetrics,
  scheduleTask,
} from '@marketing-os/queue';
import { nextNight } from './meta/campaign-sync-tasks.js';
import { hasOtherWaiting, repeatTask } from './meta/lead-tasks.js';

export const METRICS_NIGHTLY_DAYS = 7;
/** After Meta's numbers of the last days were read again (03:00). */
const NIGHTLY_AT = '03:30';

export const metricsNightlyJob = jobType({
  name: 'metrics.nightly_refresh',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema,
  restartAfterMs: 60 * 60 * 1000,
});

export interface MetricsRollups {
  /** Works out what changed. Cheap when nothing did. */
  refresh: () => Promise<void>;
  consumers: ReturnType<typeof rollupConsumers>;
  nightlyHandler(): ReturnType<typeof nightlyHandler>;
}

interface Options {
  store: MetricsRollupStore;
  now?: () => Date;
}

export function createMetricsRollups({ store, now = () => new Date() }: Options): MetricsRollups {
  const refresh = async () => {
    const done = await store.refresh(getContext().requireBusinessId());
    if (done !== 0) await getContext().db.$transaction((tx) => ensureNightly(tx, now()));
  };
  return {
    refresh,
    consumers: rollupConsumers(refresh),
    nightlyHandler: () => nightlyHandler(store, now),
  };
}

/** Starts the nightly refresh unless it is waiting or running. */
async function ensureNightly(tx: TenantTransaction, from: Date): Promise<void> {
  const ctx = getContext();
  const there = await tx.scheduledTask.findFirst({
    where: { kind: metricsNightlyJob.name, hidden: true, status: { in: ['scheduled', 'running'] } },
    select: { id: true },
  });
  if (there !== null) return;
  const { taskId } = await scheduleTask(
    tx,
    metricsNightlyJob,
    { businessId: ctx.requireBusinessId(), correlationId: ctx.correlationId },
    {
      runAt: await nextNight(tx, from, NIGHTLY_AT),
      module: 'contacts',
      title: 'Work out the dashboard numbers of the last 7 days again',
      hidden: true,
    },
  );
  await tx.scheduledTask.update({
    where: { id: taskId },
    data: { repeatPattern: '30 3 * * *' },
  });
}

function nightlyHandler(store: MetricsRollupStore, now: () => Date) {
  return defineJob(metricsNightlyJob, async ({ payload }) => {
    const { businessId, scheduledTaskId } = payload;
    const at = now();
    const days = await store.refresh(businessId, { lastDays: METRICS_NIGHTLY_DAYS, now: at });
    if (scheduledTaskId === undefined) return { days, repeating: false };
    const repeating = await getContext().db.$transaction(async (tx) => {
      if (await hasOtherWaiting(tx, metricsNightlyJob.name, scheduledTaskId)) return false;
      return repeatTask(tx, scheduledTaskId, await nextNight(tx, at, NIGHTLY_AT));
    });
    return { days, repeating };
  });
}

function rollupConsumers(refresh: () => Promise<void>) {
  return [
    defineEventConsumer<LeadReceivedEvent>({
      name: 'dashboard_leads',
      type: 'lead.received',
      versions: { 1: leadReceivedEventSchema },
      handle: refresh,
    }),
    defineEventConsumer<ModuleMetricsReportedEvent>({
      name: 'dashboard_metrics',
      type: 'module.metrics_reported',
      versions: { 1: moduleMetricsReportedEventSchema },
      handle: ({ event }) => storeModuleMetrics(event.data),
    }),
  ] as const;
}

/**
 * Stores one day of a module. Safe to repeat, and safe in the wrong order: a row changes only for a report that is newer. A key
 * that a report leaves out keeps its number.
 */
async function storeModuleMetrics({ module, date, asOf, metrics }: ModuleMetrics): Promise<void> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  const day = new Date(`${date}T00:00:00Z`);
  const at = new Date(asOf);
  await ctx.db.$transaction(async (tx) => {
    for (const { key, value, currency } of metrics) {
      const series = [key, '', '', currency ?? ''].join('|');
      const { count } = await tx.businessMetricDaily.createMany({
        data: [
          {
            businessId,
            date: day,
            module,
            metric: key,
            currency: currency ?? null,
            series,
            value: BigInt(value),
            asOf: at,
          },
        ],
        skipDuplicates: true,
      });
      if (count === 1) continue;
      await tx.businessMetricDaily.updateMany({
        where: { date: day, module, series, asOf: { lt: at } },
        data: { value: BigInt(value), asOf: at },
      });
    }
  });
}

/**
 * For the website, messaging and social modules: reports the numbers of one day to the main dashboard, in the transaction that
 * stored them (docs/api/week-8-contract-answers.md). Refuses a key or a currency that metrics.ts does not know.
 */
export async function reportModuleMetrics(
  tx: TenantTransaction,
  data: ModuleMetrics,
): Promise<{ jobId: string }> {
  const businessId = getContext().requireBusinessId();
  return publishModuleMetrics(tx, {
    id: randomUUIDv7(),
    type: 'module.metrics_reported',
    version: 1,
    businessId,
    occurredAt: data.asOf,
    source: data.module,
    entityId: businessId,
    data,
  });
}
