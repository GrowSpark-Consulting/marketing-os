/**
 * The three gateway actions on a campaign (day 19, D29): publish, retry and delete what was made. All ads
 * work starts here, so permission, approval, spend limit and log are the gateway's (rule 21).
 *
 * - Publish needs approval: an Owner's or Admin's own submit is approved by themselves, an Editor's or the
 *   AI's waits. Submitting claims the draft (`submitted`) and makes the campaign's rows in the transaction
 *   that queues the job or creates the approval, so two submits at once make one campaign.
 * - Approving moves that campaign on in the approval's own transaction: a second approve finds nothing.
 * - Retry and delete need no second approval: the campaign was approved, nothing new is spent, and deleting
 *   only takes away. The spend limit is still checked again on a retry.
 */
import { randomUUIDv7 } from 'node:crypto';
import type { CampaignStatus } from '@marketing-os/contracts';
import {
  ConflictError,
  getContext,
  localDateTime,
  NotFoundError,
  recordActivity,
} from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { z } from 'zod';
import { defineAction, type ActionDefinition, type ApprovalDescription } from '../actions.js';
import { adSpendOf, assertWithinMonthlyLimit, type AdAction } from '../ad-guardrails.js';
import { moneyText } from '../ad-spend.js';
import type { CampaignDrafts } from './campaign-drafts.js';
import { EMPTY_AD_SET_STEP, scheduleOf } from './campaign-rules.js';
import { campaignChangeActions } from './campaign-changes.js';
import { currencySupported, withUtmTags } from './campaign-spec.js';
import {
  actionsFor,
  campaignAdAction,
  campaignConflict,
  CAMPAIGN_DELETE_ACTION,
  CAMPAIGN_PUBLISH_ACTION,
  CAMPAIGN_RETRY_ACTION,
  checklistConflict,
  loadCampaign,
  NO_CHANGE,
  type CampaignRow,
} from './campaign-store.js';
import { budgetOf, storedStepsSchema } from './draft-store.js';
import { metaCampaignDeleteJob, metaCampaignPublishJob } from './jobs.js';
import { blockingItems } from './launch-checklist.js';

const publishInput = z.strictObject({
  draftId: z.uuid(),
  /** The draft as it was checked and shown to the approver: another version is not published. */
  version: z.int().positive(),
});
type PublishInput = z.infer<typeof publishInput>;
const campaignInput = z.strictObject({ campaignId: z.uuid() });

const draftTaken = () =>
  new ConflictError(
    'This campaign was submitted or changed at the same moment. Reload it and try again.',
    { details: { reason: 'draft_submitted' } },
  );

export interface CampaignActionsOptions {
  drafts: Pick<CampaignDrafts, 'launchPlan'>;
  now: () => Date;
}

/** The draft and what the approval, the guardrails and the campaign's rows take from it. */
async function submittable(
  draftId: string,
  now: Date,
  db: Pick<TenantTransaction, 'campaignDraft'> = getContext().db,
) {
  const draft = await db.campaignDraft.findFirst({ where: { id: draftId, deletedAt: null } });
  if (draft === null) throw new NotFoundError();
  const steps = storedStepsSchema.parse(draft.steps);
  return {
    draft,
    steps,
    adSet: steps.ad_set?.data ?? EMPTY_AD_SET_STEP,
    budget: budgetOf(steps, draft.adAccountTimezone, now),
  };
}
type Submittable = Awaited<ReturnType<typeof submittable>>;

const adActionOf = (plan: Submittable): AdAction | null =>
  plan.budget === null
    ? null
    : {
        adAccountExternalId: plan.draft.adAccountExternalId,
        currency: plan.draft.adAccountCurrency,
        budget: plan.budget,
        campaignDraftId: plan.draft.id,
      };

function describePlan(plan: Submittable): ApprovalDescription {
  const { draft, steps, adSet, budget } = plan;
  const { start, end } = scheduleOf(adSet, draft.adAccountTimezone);
  const when = (at: Date) =>
    `${localDateTime(at, draft.adAccountTimezone)} (${draft.adAccountTimezone})`;
  const name = steps.campaign?.data.name ?? 'Campaign';
  const money =
    budget === null
      ? 'Not set'
      : `${moneyText({ amountMinor: budget.amountMinor, currency: budget.currency })} ${budget.type === 'daily' ? 'a day' : 'in total'}`;
  return {
    title: `Publish campaign: ${name}`,
    summary: `Publish this campaign on Facebook and spend ${money}.`,
    details: [
      { label: 'Ad account', value: draft.adAccountName },
      { label: 'Budget', value: money },
      { label: 'Starts', value: start === null ? 'As soon as it is approved' : when(start) },
      { label: 'Ends', value: end === null ? 'No end date' : when(end) },
      ...(adSet.locations.length === 0
        ? []
        : [{ label: 'Places', value: adSet.locations.map((l) => l.name).join(', ') }]),
    ],
  };
}

const incomplete = () =>
  new Error('A draft passed its checklist without a name, goal, lead method or budget.');

/** Claims the draft and writes the campaign with its ad set, creative and ad: each has its ID from here on. */
async function createCampaign(
  tx: TenantTransaction,
  input: PublishInput,
  plan: Submittable,
  how: {
    status: Extract<CampaignStatus, 'waiting_for_approval' | 'publishing'>;
    reason: string | null;
    approvalId?: string;
    jobId?: string;
    approvedByUserId?: string | null;
    approvedAt?: Date;
    selfApproved?: boolean;
  },
): Promise<string> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  const { draft, steps, adSet, budget } = plan;
  const claimed = await tx.campaignDraft.updateMany({
    where: { id: draft.id, version: input.version, status: 'draft', deletedAt: null },
    data: { status: 'submitted' },
  });
  if (claimed.count !== 1) throw draftTaken();
  const campaign = steps.campaign?.data;
  const leads = steps.lead_collection?.data;
  const name = campaign?.name ?? null;
  const goal = campaign?.goal ?? null;
  const method = leads?.method ?? null;
  if (campaign === undefined || leads === undefined || budget === null) throw incomplete();
  if (name === null || goal === null || method === null) throw incomplete();
  const [campaignId, adSetId, creativeId, adId] = [
    randomUUIDv7(),
    randomUUIDv7(),
    randomUUIDv7(),
    randomUUIDv7(),
  ];
  const { start, end } = scheduleOf(adSet, draft.adAccountTimezone);
  await tx.campaign.create({
    data: {
      id: campaignId,
      businessId,
      draftId: draft.id,
      status: how.status,
      name,
      goal,
      leadMethod: method,
      adAccountExternalId: draft.adAccountExternalId,
      adAccountName: draft.adAccountName,
      currency: draft.adAccountCurrency,
      timezone: draft.adAccountTimezone,
      budgetMinor: BigInt(budget.amountMinor),
      budgetType: budget.type,
      budgetLevel: campaign.budgetLevel,
      startsAt: start,
      endsAt: end,
      requestedByType: ctx.actorType,
      requestedByUserId: ctx.userId ?? null,
      reason: how.reason,
      approvalId: how.approvalId ?? null,
      approvedByUserId: how.approvedByUserId ?? null,
      approvedAt: how.approvedAt ?? null,
      selfApproved: how.selfApproved ?? false,
      jobId: how.jobId ?? null,
    },
  });
  await tx.adSet.create({ data: { id: adSetId, businessId, campaignId, name } });
  await tx.adCreative.create({
    data: {
      id: creativeId,
      businessId,
      campaignId,
      name,
      destinationUrl:
        method === 'landing_page' && leads.landingPageUrl !== null
          ? withUtmTags(leads.landingPageUrl, { campaignId, adId })
          : null,
    },
  });
  await tx.ad.create({ data: { id: adId, businessId, adSetId, creativeId, name } });
  await recordActivity(
    'campaign.submitted',
    { type: 'campaign', id: campaignId },
    how.reason,
    {
      draftId: draft.id,
      adAccountExternalId: draft.adAccountExternalId,
      ...(how.approvalId === undefined ? {} : { approvalId: how.approvalId }),
    },
    tx,
  );
  return campaignId;
}

export function campaignActions({ drafts, now }: CampaignActionsOptions): ActionDefinition[] {
  const planOf = (input: PublishInput, tx?: TenantTransaction) =>
    submittable(input.draftId, now(), tx);

  async function found(campaignId: string): Promise<CampaignRow> {
    const row = await loadCampaign(campaignId);
    if (row === null) throw new NotFoundError();
    return row;
  }

  /** Moves the campaign to a new job, only from the state that was looked at. */
  async function takeOver(
    tx: TenantTransaction,
    campaignId: string,
    action: 'retry' | 'deleteCreated',
    status: Extract<CampaignStatus, 'publishing' | 'deleting'>,
    jobId: string,
  ): Promise<CampaignRow> {
    const row = await loadCampaign(campaignId, tx);
    if (row === null) throw new NotFoundError();
    const taken =
      actionsFor(row, now())[action] &&
      (
        await tx.campaign.updateMany({
          where: { id: row.id, status: row.status, jobId: row.jobId, updatedAt: row.updatedAt },
          data: {
            status,
            jobId,
            leaseToken: null,
            leaseUntil: null,
            failedStep: null,
            problemCode: null,
            problemMessage: null,
            problemNextStep: null,
            ...NO_CHANGE,
          },
        })
      ).count === 1;
    if (!taken) throw campaignConflict(row.status, 'That is not possible for this campaign now.');
    return row;
  }

  const publish = defineAction({
    type: CAMPAIGN_PUBLISH_ACTION,
    permission: 'drafts.write',
    needsApproval: true,
    // Only through POST …/campaign-drafts/{id}/submit; POST …/actions takes test actions only.
    input: publishInput,
    job: metaCampaignPublishJob,
    toJobPayload: (_input, base) => base,
    describe: async (input) => describePlan(await planOf(input)),
    limits: (_input, ad) => ({ ...adSpendOf(ad), changesLive: true }),
    async adAction(input) {
      const ad = adActionOf(await planOf(input));
      if (ad === null) throw new Error('No budget.');
      return ad;
    },
    /** On the submit, and again on approve: then the draft is this campaign's own. */
    async check(input) {
      const plan = await planOf(input);
      const { draft } = plan;
      const waits =
        draft.status === 'submitted' &&
        (await getContext().db.campaign.count({
          where: { draftId: draft.id, status: 'waiting_for_approval' },
        })) === 1;
      if (draft.version !== input.version || (draft.status !== 'draft' && !waits)) {
        throw draftTaken();
      }
      if (!currencySupported(draft.adAccountCurrency)) {
        throw new ConflictError(
          `We cannot publish campaigns in ${draft.adAccountCurrency} yet. Use an ad account in another currency.`,
          { details: { reason: 'currency_not_supported' } },
        );
      }
      // First, so the answer names the month and the amounts instead of a checklist item.
      const ad = adActionOf(plan);
      if (ad !== null) await assertWithinMonthlyLimit(ad, now());
      const { checklist } = await drafts.launchPlan(draft.id, { openPage: true });
      const failing = blockingItems(checklist.items);
      if (failing.length > 0) throw checklistConflict(failing);
    },
    async onApprovalRequested(tx, input, { approvalId, reason }) {
      await createCampaign(tx, input, await planOf(input, tx), {
        status: 'waiting_for_approval',
        reason,
        approvalId,
      });
    },
    async inTransaction(tx, input, jobId, allowed) {
      const approvedByUserId = getContext().userId ?? null;
      const approvedAt = now();
      let campaignId: string;
      if (allowed.approvalId === null) {
        campaignId = await createCampaign(tx, input, await planOf(input, tx), {
          status: 'publishing',
          reason: allowed.reason,
          jobId,
          // Autopilot: within the limits an Owner or Admin set; nobody approved this one.
          approvedByUserId: allowed.selfApproved ? approvedByUserId : null,
          approvedAt,
          selfApproved: allowed.selfApproved,
        });
      } else {
        const row = await tx.campaign.findFirst({
          where: { approvalId: allowed.approvalId },
          select: { id: true },
        });
        const moved = await tx.campaign.updateMany({
          where: { approvalId: allowed.approvalId, status: 'waiting_for_approval' },
          data: { status: 'publishing', jobId, approvedByUserId, approvedAt },
        });
        if (row === null || moved.count !== 1) throw draftTaken();
        campaignId = row.id;
      }
      await recordActivity(
        'campaign.publish_approved',
        { type: 'campaign', id: campaignId },
        allowed.approvalId === null ? allowed.reason : null,
        {
          draftId: input.draftId,
          ...(allowed.approvalId === null
            ? {
                selfApproved: allowed.selfApproved,
                ...(allowed.autopilot ? { autopilot: true } : {}),
                approvedByUserId: allowed.selfApproved ? approvedByUserId : null,
              }
            : { approvalId: allowed.approvalId, selfApproved: false, approvedByUserId }),
        },
        tx,
      );
    },
  });

  const retry = defineAction({
    type: CAMPAIGN_RETRY_ACTION,
    permission: 'drafts.write',
    needsApproval: false,
    input: campaignInput,
    job: metaCampaignPublishJob,
    toJobPayload: (_input, base) => base,
    describe: async ({ campaignId }) => {
      const { name } = await found(campaignId);
      return {
        title: `Publish again: ${name}`.slice(0, 200),
        summary: 'Go on publishing this campaign on Facebook from the step where it stopped.',
        details: [{ label: 'Campaign', value: name }],
      };
    },
    limits: (_input, ad) => ({ ...adSpendOf(ad), changesLive: true }),
    adAction: async ({ campaignId }) => campaignAdAction(await found(campaignId), now()),
    async check({ campaignId }) {
      const row = await found(campaignId);
      if (!actionsFor(row, now()).retry) {
        throw campaignConflict(row.status, 'There is nothing to try again for this campaign now.');
      }
    },
    async inTransaction(tx, { campaignId }, jobId) {
      const row = await takeOver(tx, campaignId, 'retry', 'publishing', jobId);
      await recordActivity(
        'campaign.retry_requested',
        { type: 'campaign', id: row.id },
        null,
        { from: row.status, step: row.failedStep },
        tx,
      );
    },
  });

  const remove = defineAction({
    type: CAMPAIGN_DELETE_ACTION,
    permission: 'drafts.write',
    needsApproval: false,
    input: campaignInput,
    job: metaCampaignDeleteJob,
    toJobPayload: (_input, base) => base,
    describe: async ({ campaignId }) => {
      const { name } = await found(campaignId);
      return {
        title: `Delete unfinished campaign: ${name}`.slice(0, 200),
        summary: 'Delete on Facebook what was made of this campaign. It never ran.',
        details: [{ label: 'Campaign', value: name }],
      };
    },
    limits: () => ({ changesLive: true }),
    adAction: async ({ campaignId }) => ({
      ...campaignAdAction(await found(campaignId), now()),
      budget: null,
    }),
    async check({ campaignId }) {
      const row = await found(campaignId);
      if (!actionsFor(row, now()).deleteCreated) {
        throw campaignConflict(row.status, 'This campaign cannot be deleted here now.');
      }
    },
    async inTransaction(tx, { campaignId }, jobId) {
      const row = await takeOver(tx, campaignId, 'deleteCreated', 'deleting', jobId);
      if (row.scheduledTaskId !== null) {
        // Its start must not wait in Scheduled Tasks any more.
        const stopped = await tx.scheduledTask.updateMany({
          where: { id: row.scheduledTaskId, status: { in: ['scheduled', 'paused', 'failed'] } },
          data: { status: 'cancelled', queueJobId: null, nextRunAt: null },
        });
        if (stopped.count === 1) {
          await recordActivity(
            'scheduled_task.cancelled',
            { type: 'scheduled_task', id: row.scheduledTaskId },
            null,
            { kind: 'meta.campaign_start', from: row.scheduledTask?.status ?? 'scheduled' },
            tx,
          );
        }
      }
      await recordActivity(
        'campaign.delete_requested',
        { type: 'campaign', id: row.id },
        null,
        { from: row.status },
        tx,
      );
    },
  });

  return [publish, retry, remove, ...campaignChangeActions({ now })];
}
