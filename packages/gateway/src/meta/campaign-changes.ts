/**
 * The gateway actions on a campaign that ran (day 20, D30): pause, resume, a new budget, pause all.
 *
 * - Pause: a member's and the system's run at once; the AI's always waits for approval (V1 plan 9.7). It
 *   overrides whatever is under way, and no switch or limit stops it: a pause only ever stops spending.
 * - Resume: no approval for a member. The monthly limit is checked here, everything else that can have
 *   changed by the worker right before it switches on (campaign-last-checks.ts).
 * - Budget: more than the daily change limit (D27) needs an Owner or Admin: the guardrail decides.
 * - One change at a time: a second resume or budget change is refused (409) while one is under way or
 *   waits in the inbox.
 *
 * - Hold (day 21, D31): "Pause all" and the monthly limit put what they stop on hold. Then only an Owner or
 *   Admin resumes it (pause-hold.ts), and the AI may do nothing with it.
 *
 * The rows change in the transaction that queues the job; only the job talks to Meta (campaign-control.ts).
 */
import type { CampaignHoldKind, CampaignPauseReason, Money } from '@marketing-os/contracts';
import { ConflictError, getContext, NotFoundError, recordActivity } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction } from '@marketing-os/queue';
import { z } from 'zod';
import { defineAction, type ActionDefinition, type Allowed } from '../actions.js';
import { adSpendOf, type AdAction } from '../ad-guardrails.js';
import { moneyText } from '../ad-spend.js';
import { letGo } from './campaign-hold.js';
import { PROBLEMS } from './campaign-problems.js';
import {
  actionsFor,
  budgetAtDayStart,
  CAMPAIGN_BUDGET_ACTION,
  CAMPAIGN_INCLUDE,
  CAMPAIGN_PAUSE_ACTION,
  CAMPAIGN_PAUSE_ALL_ACTION,
  CAMPAIGN_RESUME_ACTION,
  campaignAdAction,
  campaignConflict,
  campaignMoney,
  changeWaits,
  changing,
  loadCampaign,
  mayRun,
  NO_CHANGE,
  onHold,
  type CampaignRow,
} from './campaign-store.js';
import { metaCampaignChangeJob, metaCampaignPauseJob } from './jobs.js';
import { assertMayLift, assertNotHeldFromAi, assertNotOnHold } from './pause-hold.js';

const campaignInput = z.strictObject({ campaignId: z.uuid() });
const minor = z.int().positive().max(Number.MAX_SAFE_INTEGER);
const budgetInput = z.strictObject({
  campaignId: z.uuid(),
  /** The budget the member saw: a budget that changed meanwhile is not overwritten. */
  fromMinor: minor,
  toMinor: minor,
});
const pauseAllInput = z.strictObject({
  /** Meta's ID; null: every ad account. */
  adAccountExternalId: z
    .string()
    .regex(/^\d{1,32}$/)
    .nullable(),
});

const conflict = (reason: string, message: string) =>
  new ConflictError(message, { details: { reason } });

/** Why a resume or budget change cannot start now. */
export function assertChangeable(row: CampaignRow, action: 'resume' | 'editBudget', now: Date) {
  if (changing(row, now)) {
    throw conflict(
      'change_in_progress',
      'Another change of this campaign is under way. Wait a moment.',
    );
  }
  if (changeWaits(row)) {
    throw conflict(
      'change_pending',
      'Another change of this campaign waits for approval. Decide on it, or cancel it, first.',
    );
  }
  if (!actionsFor(row, now)[action]) {
    throw action === 'resume'
      ? notPaused(row)
      : campaignConflict(
          row.status,
          'Only the budget of a running or paused campaign can be changed.',
        );
  }
}
const notPaused = (row: CampaignRow) =>
  campaignConflict(row.status, 'Only a paused campaign that has not ended can be resumed.');

/** Who asked: after an approval that is not who approves it. */
async function requesterOf(tx: TenantTransaction, allowed: Allowed) {
  const ctx = getContext();
  if (allowed.approvalId === null) return { type: ctx.actorType, userId: ctx.userId ?? null };
  const approval = await tx.approval.findFirst({
    where: { id: allowed.approvalId },
    select: { requestedByType: true, requestedByUserId: true },
  });
  return {
    type: approval?.requestedByType ?? ctx.actorType,
    userId: approval?.requestedByUserId ?? null,
  };
}
const howAllowed = (allowed: Allowed) =>
  allowed.approvalId === null
    ? { selfApproved: allowed.selfApproved, ...(allowed.autopilot ? { autopilot: true } : {}) }
    : { approvalId: allowed.approvalId };
const reasonOf = (allowed: Allowed) => (allowed.approvalId === null ? allowed.reason : null);
/** Why it was asked for, also when that was before an approval. */
async function reasonGiven(tx: TenantTransaction, allowed: Allowed): Promise<string | null> {
  if (allowed.approvalId === null) return allowed.reason;
  const approval = await tx.approval.findFirst({
    where: { id: allowed.approvalId },
    select: { reason: true },
  });
  return approval?.reason ?? null;
}

/** Pausing, for the actions below and for the deletion of a business (D36). */
function campaignPausing(now: () => Date) {
  async function found(campaignId: string, tx?: TenantTransaction): Promise<CampaignRow> {
    const row = await loadCampaign(campaignId, tx);
    if (row === null) throw new NotFoundError();
    return row;
  }
  /**
   * Gives the campaign to the pause job, whatever is under way. Never refused because something changed at
   * the same moment: it looks again. Answers until when an older job may still have a call on its way.
   */
  async function takeForPause(
    tx: TenantTransaction,
    campaignId: string,
    jobId: string,
    cause: CampaignPauseReason,
    by: { type: 'user' | 'ai' | 'system'; userId: string | null },
    allowed: Allowed,
    all: boolean,
    /** Puts it on hold as well; null: a pause of this one campaign. */
    hold: CampaignHoldKind | null = null,
  ): Promise<Date | null | 'nothing'> {
    const why = hold === null ? null : await reasonGiven(tx, allowed);
    for (let look = 0; look < 5; look += 1) {
      const row = await found(campaignId, tx);
      const making = row.status === 'publishing' || row.status === 'waiting_for_images';
      const waits = row.status === 'scheduled';
      if (!mayRun(row) && !(all && (making || waits))) return 'nothing';
      const taken = await tx.campaign.updateMany({
        where: { id: row.id, status: row.status, jobId: row.jobId },
        data: {
          jobId,
          ...letGo,
          ...NO_CHANGE,
          changeKind: 'pause',
          changeStatus: 'in_progress',
          changePauseReason: cause,
          changeRequestedAt: now(),
          changeRequestedByType: by.type,
          changeRequestedByUserId: by.userId,
          // The first hold stays: it says since when, and what has to be put right.
          ...(hold === null || row.holdKind !== null
            ? {}
            : {
                holdKind: hold,
                heldAt: now(),
                heldByType: by.type,
                heldByUserId: by.userId,
                holdReason: why,
              }),
          ...(making
            ? {
                status: 'blocked' as const,
                failedStep:
                  row.publishStep === 'ad' ? ('activate' as const) : (row.publishStep ?? 'images'),
                problemCode: PROBLEMS.stoppedByPause.code,
                problemMessage: PROBLEMS.stoppedByPause.message,
                problemNextStep: PROBLEMS.stoppedByPause.nextStep,
              }
            : {}),
        },
      });
      if (taken.count !== 1) continue;
      if (waits && row.scheduledTaskId !== null) {
        // Its start waits in Scheduled Tasks as if someone paused it there: resumed there as well.
        const stopped = await tx.scheduledTask.updateMany({
          where: { id: row.scheduledTaskId, status: 'scheduled' },
          data: { status: 'paused', queueJobId: null },
        });
        if (stopped.count === 1) {
          await recordActivity(
            'scheduled_task.paused',
            { type: 'scheduled_task', id: row.scheduledTaskId },
            null,
            { kind: 'meta.campaign_start', from: 'scheduled' },
            tx,
          );
        }
      }
      await recordActivity(
        'campaign.pause_requested',
        { type: 'campaign', id: row.id },
        reasonOf(allowed),
        {
          cause,
          from: row.status,
          ...(hold === null ? {} : { hold: row.holdKind ?? hold }),
          ...(allowed.approvalId === null ? {} : { approvalId: allowed.approvalId }),
        },
        tx,
      );
      return row.leaseUntil !== null && row.leaseUntil > now() ? row.leaseUntil : null;
    }
    throw new Error(`Campaign ${campaignId} kept changing while it was paused.`);
  }

  /** A call to switch on may be on its way: paused once more when its time is over. */
  async function pauseOnceMore(tx: TenantTransaction, jobId: string, after: Date | null) {
    if (after === null) return;
    const ctx = getContext();
    await enqueueInTransaction(
      tx,
      metaCampaignPauseJob,
      {
        businessId: ctx.requireBusinessId(),
        correlationId: ctx.correlationId,
        ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
        forJobId: jobId,
      },
      { runAt: new Date(after.getTime() + 5000) },
    );
  }

  const causeOf = (type: 'user' | 'ai' | 'system'): CampaignPauseReason =>
    type === 'ai' ? 'ai' : type === 'system' ? 'monthly_limit' : 'person';

  /** Every campaign that runs or is about to, of one ad account or (null) of all. */
  async function pauseAllOf(
    tx: TenantTransaction,
    {
      adAccountExternalId,
      jobId,
      by,
      allowed,
    }: {
      adAccountExternalId: string | null;
      jobId: string;
      by: { type: 'user' | 'ai' | 'system'; userId: string | null };
      allowed: Allowed;
    },
  ): Promise<number> {
    // The monthly limit pauses what runs. What is still being made meets the limit in its last checks.
    const everything = by.type !== 'system';
    const rows = await tx.campaign.findMany({
      where: {
        ...(adAccountExternalId === null ? {} : { adAccountExternalId }),
        OR: [
          { status: 'active' },
          { metaState: 'active' },
          { changeStatus: 'in_progress' },
          ...(everything
            ? [
                {
                  status: {
                    in: [
                      'publishing' as const,
                      'waiting_for_images' as const,
                      'scheduled' as const,
                    ],
                  },
                },
              ]
            : []),
        ],
      },
      include: CAMPAIGN_INCLUDE,
    });
    let until: Date | null = null;
    let count = 0;
    for (const row of rows) {
      const left = await takeForPause(
        tx,
        row.id,
        jobId,
        causeOf(by.type),
        by,
        allowed,
        everything,
        everything ? 'pause_all' : 'monthly_limit',
      );
      if (left === 'nothing') continue;
      count += 1;
      if (left !== null && (until === null || left > until)) until = left;
    }
    await pauseOnceMore(tx, jobId, until);
    await recordActivity(
      'campaign.pause_all_requested',
      null,
      reasonOf(allowed),
      { adAccountExternalId, campaigns: count },
      tx,
    );
    return count;
  }

  return { found, takeForPause, pauseOnceMore, pauseAllOf, causeOf };
}

/**
 * Pauses everything because the business is being deleted (D36), as the Owner who asked for it. In the caller's
 * transaction, with its own job. The number of campaigns it had to pause.
 */
export async function pauseForDeletion(
  tx: TenantTransaction,
  { userId, now }: { userId: string | null; now: () => Date },
): Promise<number> {
  const ctx = getContext();
  const { jobId } = await enqueueInTransaction(tx, metaCampaignPauseJob, {
    businessId: ctx.requireBusinessId(),
    correlationId: ctx.correlationId,
    ...(userId === null ? {} : { userId }),
  });
  return campaignPausing(now).pauseAllOf(tx, {
    adAccountExternalId: null,
    jobId,
    by: { type: 'user', userId },
    allowed: {
      approvalId: null,
      selfApproved: true,
      autopilot: false,
      reason: 'The business is being deleted.',
    },
  });
}

export function campaignChangeActions({ now }: { now: () => Date }): ActionDefinition[] {
  const { found, takeForPause, pauseOnceMore, pauseAllOf, causeOf } = campaignPausing(now);
  const pauses = (
    row: Pick<CampaignRow, 'adAccountExternalId' | 'currency' | 'draftId'>,
  ): AdAction => ({
    adAccountExternalId: row.adAccountExternalId,
    currency: row.currency,
    budget: null,
    campaignDraftId: row.draftId,
    pausesLive: true,
  });

  /** Marks the campaign that waits for the approval. One at a time. */
  async function waitFor(
    tx: TenantTransaction,
    { campaignId }: { campaignId: string },
    { approvalId }: { approvalId: string },
  ): Promise<void> {
    const row = await found(campaignId, tx);
    const marked =
      !changeWaits(row) &&
      (
        await tx.campaign.updateMany({
          where: { id: row.id, pendingApprovalId: row.pendingApprovalId },
          data: { pendingApprovalId: approvalId },
        })
      ).count === 1;
    if (!marked) {
      throw conflict('change_pending', 'A change of this campaign already waits for approval.');
    }
  }

  const pause = defineAction({
    type: CAMPAIGN_PAUSE_ACTION,
    permission: 'drafts.write',
    needsApproval: false,
    input: campaignInput,
    job: metaCampaignPauseJob,
    toJobPayload: (_input, base) => base,
    describe: async ({ campaignId }) => {
      const { name, adAccountName } = await found(campaignId);
      return {
        title: `Pause campaign: ${name}`.slice(0, 200),
        summary: 'Pause this campaign on Facebook. It stops spending.',
        details: [
          { label: 'Campaign', value: name },
          { label: 'Ad account', value: adAccountName },
        ],
      };
    },
    limits: () => ({ changesLive: true }),
    adAction: async ({ campaignId }) => pauses(await found(campaignId)),
    async check({ campaignId }) {
      const row = await found(campaignId);
      assertNotHeldFromAi(row);
      if (!actionsFor(row, now()).pause) {
        throw campaignConflict(row.status, 'This campaign is not running.');
      }
    },
    onApprovalRequested: (tx, input, approval) => waitFor(tx, input, approval),
    async inTransaction(tx, { campaignId }, jobId, allowed) {
      const by = await requesterOf(tx, allowed);
      const until = await takeForPause(tx, campaignId, jobId, causeOf(by.type), by, allowed, false);
      if (until === 'nothing') {
        const { status } = await found(campaignId, tx);
        throw campaignConflict(status, 'This campaign is not running.');
      }
      await pauseOnceMore(tx, jobId, until);
    },
  });

  /** Gives the campaign to the job of a resume or budget change, from the state that was looked at. */
  async function takeForChange(
    tx: TenantTransaction,
    row: CampaignRow,
    jobId: string,
    kind: 'resume' | 'budget',
    allowed: Allowed,
    budgetMinor: number | null,
  ): Promise<void> {
    const by = await requesterOf(tx, allowed);
    const taken = await tx.campaign.updateMany({
      where: {
        id: row.id,
        status: row.status,
        jobId: row.jobId,
        budgetMinor: row.budgetMinor,
        changeStatus: row.changeStatus,
        changeRequestedAt: row.changeRequestedAt,
        pendingApprovalId: row.pendingApprovalId,
      },
      data: {
        jobId,
        ...letGo,
        ...NO_CHANGE,
        changeKind: kind,
        changeStatus: 'in_progress',
        changeBudgetMinor: budgetMinor === null ? null : BigInt(budgetMinor),
        changeRequestedAt: now(),
        changeRequestedByType: by.type,
        changeRequestedByUserId: by.userId,
      },
    });
    if (taken.count !== 1) {
      throw conflict(
        'change_in_progress',
        'This campaign was changed at the same moment. Reload it.',
      );
    }
  }

  const resume = defineAction({
    type: CAMPAIGN_RESUME_ACTION,
    permission: 'drafts.write',
    needsApproval: false,
    input: campaignInput,
    job: metaCampaignChangeJob,
    toJobPayload: (_input, base) => base,
    describe: async ({ campaignId }) => {
      const row = await found(campaignId);
      return {
        title: `Resume campaign: ${row.name}`.slice(0, 200),
        summary: 'Switch this paused campaign on again on Facebook. It spends money again.',
        details: [
          { label: 'Campaign', value: row.name },
          { label: 'Budget', value: budgetText(row, campaignMoney(row)) },
        ],
      };
    },
    limits: (_input, ad) => ({ ...adSpendOf(ad), changesLive: true }),
    adAction: async ({ campaignId }) => campaignAdAction(await found(campaignId), now()),
    // `check` runs before an approval too, when this very change is the one that waits.
    async check({ campaignId }) {
      const row = await found(campaignId);
      await assertMayLift(row, now());
      assertChangeable({ ...row, pendingApproval: null }, 'resume', now());
      // Stopped before it ever ran: the publish goes on (CAMPAIGN_RETRY_ACTION).
      if (row.status !== 'paused' && row.status !== 'active') throw notPaused(row);
    },
    onApprovalRequested: (tx, input, approval) => waitFor(tx, input, approval),
    async inTransaction(tx, { campaignId }, jobId, allowed) {
      const row = await found(campaignId, tx);
      // Asked for by someone else, perhaps before it was put on hold: an approval does not lift it.
      if (allowed.approvalId !== null) assertNotOnHold(row);
      assertChangeable(row, 'resume', now());
      await takeForChange(tx, row, jobId, 'resume', allowed, null);
      await recordActivity(
        'campaign.resume_requested',
        { type: 'campaign', id: row.id },
        reasonOf(allowed),
        { ...howAllowed(allowed), ...(onHold(row) ? { hold: row.holdKind } : {}) },
        tx,
      );
    },
  });

  const budgetText = (row: CampaignRow, money: Money) =>
    `${moneyText(money)} ${row.budgetType === 'daily' ? 'a day' : 'in total'}`;

  const budget = defineAction({
    type: CAMPAIGN_BUDGET_ACTION,
    permission: 'drafts.write',
    needsApproval: false,
    input: budgetInput,
    job: metaCampaignChangeJob,
    toJobPayload: (_input, base) => base,
    describe: async ({ campaignId, fromMinor, toMinor }) => {
      const row = await found(campaignId);
      const text = (amountMinor: number) =>
        budgetText(row, { amountMinor, currency: row.currency });
      return {
        title: `Change budget: ${row.name}`.slice(0, 200),
        summary: `Change the budget of this campaign from ${text(fromMinor)} to ${text(toMinor)}.`,
        details: [
          { label: 'Campaign', value: row.name },
          { label: 'Budget now', value: text(fromMinor) },
          { label: 'New budget', value: text(toMinor) },
        ],
      };
    },
    limits: (_input, ad) => ({ ...adSpendOf(ad), changesLive: true }),
    async adAction({ campaignId, toMinor }) {
      const at = now();
      const row = await found(campaignId);
      const ad = campaignAdAction(row, at);
      return {
        ...ad,
        budget: ad.budget === null ? null : { ...ad.budget, amountMinor: toMinor },
        budgetChange: {
          currentMinor: Number(row.budgetMinor),
          dayStartMinor: budgetAtDayStart(row, at),
        },
      };
    },
    async check({ campaignId, fromMinor }) {
      const row = await found(campaignId);
      assertNotHeldFromAi(row);
      assertChangeable({ ...row, pendingApproval: null }, 'editBudget', now());
      if (Number(row.budgetMinor) !== fromMinor) throw budgetMoved();
    },
    onApprovalRequested: (tx, input, approval) => waitFor(tx, input, approval),
    async inTransaction(tx, { campaignId, fromMinor, toMinor }, jobId, allowed) {
      const row = await found(campaignId, tx);
      assertNotHeldFromAi(row, (await requesterOf(tx, allowed)).type);
      assertChangeable(row, 'editBudget', now());
      if (Number(row.budgetMinor) !== fromMinor) throw budgetMoved();
      await takeForChange(tx, row, jobId, 'budget', allowed, toMinor);
      const money = (amountMinor: number) => ({ amountMinor, currency: row.currency });
      await recordActivity(
        'campaign.budget_change_requested',
        { type: 'campaign', id: row.id },
        reasonOf(allowed),
        { from: money(fromMinor), to: money(toMinor), ...howAllowed(allowed) },
        tx,
      );
    },
  });
  const budgetMoved = () =>
    conflict(
      'budget_changed',
      'The budget was changed meanwhile. Reload the campaign and try again.',
    );

  const pauseAll = defineAction({
    type: CAMPAIGN_PAUSE_ALL_ACTION,
    // Owner and Admin (D2). The system does the same when an ad account reaches its monthly limit.
    permission: 'approvals.decide',
    needsApproval: false,
    input: pauseAllInput,
    job: metaCampaignPauseJob,
    toJobPayload: (_input, base) => base,
    describe: ({ adAccountExternalId }) => ({
      title: 'Pause all campaigns',
      summary:
        adAccountExternalId === null
          ? 'Pause every campaign on Facebook, in every ad account.'
          : 'Pause every campaign of this ad account on Facebook.',
      details:
        adAccountExternalId === null ? [] : [{ label: 'Ad account', value: adAccountExternalId }],
    }),
    limits: () => ({ changesLive: true }),
    adAction: ({ adAccountExternalId }) =>
      Promise.resolve(
        // Without a budget the guardrails look at neither the ad account nor the currency.
        pauses({ adAccountExternalId: adAccountExternalId ?? 'all', currency: '', draftId: '' }),
      ),
    async check({ adAccountExternalId }) {
      if (adAccountExternalId === null) return;
      const { db } = getContext();
      const known =
        (await db.campaign.count({ where: { adAccountExternalId } })) > 0 ||
        (await db.connectedAsset.count({
          where: { kind: 'ad_account', externalId: adAccountExternalId },
        })) > 0;
      if (!known) throw new NotFoundError();
    },
    async inTransaction(tx, { adAccountExternalId }, jobId, allowed) {
      const by = await requesterOf(tx, allowed);
      await pauseAllOf(tx, { adAccountExternalId, jobId, by, allowed });
    },
  });

  return [pause, resume, budget, pauseAll];
}
