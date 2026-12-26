/**
 * The daily Meta check (Week 2 plan day 13; D23; day 15 adds the ad account and Page re-check, see
 * handlers.ts): one hidden scheduled task per connected business (CLAUDE.md rule 8: recorded in
 * scheduled_tasks; a system task, so Module 6 lists it only with includeSystem and nobody can pause
 * or cancel it). Each run schedules the next day's run while the connection is not disconnected.
 */
import type { TenantTransaction } from '@marketing-os/db';
import { getContext } from '@marketing-os/core';
import { scheduleTask } from '@marketing-os/queue';
import { metaTokenHealthJob } from './jobs.js';

/** The check runs this long after the previous one (or after the connect). */
export const TOKEN_HEALTH_INTERVAL_MS = 24 * 60 * 60 * 1000;

const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Schedules the check for the day after `from`, unless one is already waiting (a reconnect on the
 * same day keeps the existing one).
 */
export async function scheduleTokenHealth(
  tx: TenantTransaction,
  connectionId: string,
  from: Date,
): Promise<void> {
  const ctx = getContext();
  const waiting = await tx.scheduledTask.findFirst({
    where: { kind: metaTokenHealthJob.name, status: 'scheduled', hidden: true },
    select: { id: true },
  });
  if (waiting !== null) return;
  const runAt = new Date(from.getTime() + TOKEN_HEALTH_INTERVAL_MS);
  await scheduleTask(
    tx,
    metaTokenHealthJob,
    {
      businessId: ctx.requireBusinessId(),
      correlationId: ctx.correlationId,
      connectionId,
      day: utcDay(runAt),
    },
    {
      runAt,
      module: 'meta_ads',
      title: 'Check the Facebook connection and ad accounts',
      hidden: true,
    },
  );
}
