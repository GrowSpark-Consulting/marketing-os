/**
 * Approval expiry (Week 1 plan day 6): when an approval is requested, the gateway schedules this
 * job for its expiry time (a delayed job through the outbox, `run_at`). If the approval is still
 * pending then, it becomes `expired`, the activity log says so (as the system), and the member who
 * asked is told.
 *
 * Approve also refuses an approval past its expiry, so nothing depends on this job running on time.
 * Started a little early (clocks differ), it fails with `not_due` and BullMQ retries it with backoff.
 */
import { getContext, recordActivity } from '@marketing-os/core';
import { defineJob, jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';
import { releaseCampaign } from '../meta/campaign-store.js';
import { notifyUsers } from '../notifications.js';

export const approvalExpireJob = jobType({
  name: 'approvals.expire',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ approvalId: z.uuid() }),
  jobId: (payload) => `approval-expire-${payload.approvalId}`,
});

export type ExpireOutcome = 'expired' | 'not_pending' | 'not_due';

/** Marks one approval expired if it is pending and past its expiry. Logs and notifies once. */
export async function expireApproval(approvalId: string, now: Date): Promise<ExpireOutcome> {
  const ctx = getContext();
  return ctx.db.$transaction(async (tx) => {
    const approval = await tx.approval.findFirst({
      where: { id: approvalId },
      select: {
        status: true,
        expiresAt: true,
        actionType: true,
        title: true,
        requestedByUserId: true,
      },
    });
    if (approval?.status !== 'pending') return 'not_pending';
    if (approval.expiresAt > now) return 'not_due';
    const changed = await tx.approval.updateMany({
      where: { id: approvalId, status: 'pending', expiresAt: { lte: now } },
      data: { status: 'expired', decidedAt: now },
    });
    if (changed.count === 0) return 'not_pending';
    await recordActivity(
      'approval.expired',
      { type: 'approval', id: approvalId },
      null,
      { actionType: approval.actionType },
      tx,
    );
    await releaseCampaign(tx, { id: approvalId, actionType: approval.actionType }, 'expired');
    if (approval.requestedByUserId !== null) {
      await notifyUsers(
        [approval.requestedByUserId],
        {
          type: 'approval.decided',
          title: 'Request expired',
          body: `Nobody approved "${approval.title}" in time, so it expired.`,
          path: `/approvals?approvalId=${approvalId}`,
          entity: { type: 'approval', id: approvalId },
        },
        tx,
      );
    }
    return 'expired';
  });
}

export function approvalExpireHandler(now: () => Date = () => new Date()) {
  return defineJob(approvalExpireJob, async ({ payload }) => {
    const outcome = await expireApproval(payload.approvalId, now());
    // Retried with backoff (define-job.ts): the expiry time has not quite come yet.
    if (outcome === 'not_due') throw new Error('not_due');
    return { outcome };
  });
}
