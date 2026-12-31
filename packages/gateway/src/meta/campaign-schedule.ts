/**
 * A campaign's start as a scheduled task (day 19, D29; V1 plan 9.7: "rescheduling a start date runs the
 * guardrails and approval rules again"). The registry (scheduled-tasks/change.ts) asks here what moving the
 * start means for the ad spend, and moves the campaign's own start with the task's.
 */
import { hasPermission } from '@marketing-os/contracts';
import { ConflictError, NotFoundError, getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import type { AdAction } from '../ad-guardrails.js';
import { roleOf } from '../policy.js';
import { campaignAdAction, NO_HOLD, onHold } from './campaign-store.js';
import { assertMayLift, assertNotHeldFromAi, assertNotOnHold } from './pause-hold.js';

const DAY_MS = 86_400_000;

/** What the campaign spends when it starts at `runAt` (null: now). 409 when it would start too late. */
export async function adActionOfStart(
  taskId: string,
  runAt: Date | null,
  now: Date,
): Promise<AdAction> {
  const campaign = await getContext().db.campaign.findFirst({ where: { scheduledTaskId: taskId } });
  if (campaign === null) throw new NotFoundError();
  const start = runAt ?? now;
  if (campaign.endsAt !== null) {
    const runs = campaign.endsAt.getTime() - start.getTime();
    // Meta: with a daily budget a campaign runs for more than a day.
    if (runs <= (campaign.budgetType === 'daily' ? DAY_MS : 0)) {
      throw new ConflictError(
        runs <= 0
          ? 'The campaign ends before this time. Choose an earlier start.'
          : 'With a daily budget the campaign must run for more than 24 hours. Choose an earlier start.',
        { details: { reason: 'start_after_end' } },
      );
    }
  }
  return campaignAdAction(campaign, now, start);
}

/**
 * Day 21 (D31): the start of a campaign on hold can be moved, by a member, and stays on hold. It starts only
 * after an Owner or Admin resumed the campaign itself. Nothing for other tasks.
 *
 * `lifts`: it is on hold because an Owner or Admin stopped this start here (D48), and an Owner or Admin starts
 * it again here, themselves: that ends the hold. Not by approving what somebody asked for (`asked`).
 */
export async function assertStartNotHeld(
  taskId: string,
  change: 'reschedule' | 'resume' | 'run_now' | 'retry',
  now: Date,
  asked = false,
): Promise<{ lifts: boolean }> {
  const campaign = await getContext().db.campaign.findFirst({ where: { scheduledTaskId: taskId } });
  if (campaign === null) return { lifts: false };
  if (change === 'reschedule') {
    assertNotHeldFromAi(campaign);
    return { lifts: false };
  }
  const own = change !== 'retry' && !asked && campaign.holdKind === 'start_stopped';
  if (!own || !onHold(campaign)) {
    assertNotOnHold(campaign);
    return { lifts: false };
  }
  await assertMayLift(campaign, now);
  return { lifts: true };
}

/**
 * In the transaction that pauses or cancels a start still to come (D48): stopped by an Owner or Admin, only an
 * Owner or Admin starts it again. A hold that is there stays as it is. True when it was put on hold.
 */
export async function holdStoppedStart(
  tx: Pick<TenantTransaction, 'campaign'>,
  taskId: string,
  now: Date,
): Promise<boolean> {
  const { actorType, userId } = getContext();
  if (actorType !== 'user' || userId === undefined) return false;
  const role = await roleOf(userId);
  if (role === undefined || !hasPermission(role, 'approvals.decide')) return false;
  const held = await tx.campaign.updateMany({
    where: { scheduledTaskId: taskId, status: 'scheduled', holdKind: null },
    data: {
      holdKind: 'start_stopped',
      heldAt: now,
      heldByType: 'user',
      heldByUserId: userId,
      holdReason: null,
    },
  });
  return held.count === 1;
}

/** In the transaction that starts the task again, after `assertStartNotHeld` said it `lifts` the hold. */
export async function liftStoppedStart(
  tx: Pick<TenantTransaction, 'campaign'>,
  taskId: string,
): Promise<void> {
  await tx.campaign.updateMany({
    where: { scheduledTaskId: taskId, holdKind: 'start_stopped' },
    data: NO_HOLD,
  });
}

/** In the transaction that moves the task. */
export async function moveCampaignStart(
  tx: Pick<TenantTransaction, 'campaign'>,
  taskId: string,
  startsAt: Date,
): Promise<void> {
  await tx.campaign.updateMany({
    where: { scheduledTaskId: taskId, activatedAt: null },
    data: { startsAt },
  });
}
