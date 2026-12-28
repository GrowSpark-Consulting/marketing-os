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
 * - Day 21 (D31): an approval is for one version of the draft and what it would publish (`planHash`). Either
 *   changed: 409 `draft_changed`, and the approval is closed (approvals.ts). A retry also takes a campaign off
 *   hold (`liftHold`), for an Owner or Admin.
 */
import { createHash, randomUUIDv7 } from 'node:crypto';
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
import {
  defineAction,
  type ActionDefinition,
  type Allowed,
  type ApprovalDescription,
} from '../actions.js';
import { adSpendOf, assertWithinMonthlyLimit, type AdAction } from '../ad-guardrails.js';
import { moneyText } from '../ad-spend.js';
import type { CampaignDrafts, LaunchPlan } from './campaign-drafts.js';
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
  draftChangedConflict,
  loadCampaign,
  NO_CHANGE,
  onHold,
  type CampaignRow,
} from './campaign-store.js';
import { budgetOf, storedStepsSchema } from './draft-store.js';
import { metaCampaignDeleteJob, metaCampaignPublishJob } from './jobs.js';
import { blockingItems } from './launch-checklist.js';
import { assertMayLift, assertNotHeldFromAi, assertNotOnHold } from './pause-hold.js';

const publishInput = z.strictObject({
  draftId: z.uuid(),
  /** The draft as it was checked and shown to the approver: another version is not published. */
  version: z.int().positive(),
  /** What it would publish (planHashOf). Missing: asked for before day 21. */
  planHash: z.string().optional(),
});
type PublishInput = z.infer<typeof publishInput>;
const campaignInput = z.strictObject({ campaignId: z.uuid() });
const retryInput = z.strictObject({
  campaignId: z.uuid(),
  /** Day 21: an Owner or Admin resumes a campaign that was stopped before it ran. */
  liftHold: z.boolean().optional(),
});

/** JSON with its keys in order: the database does not keep theirs. */
const inOrder = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(inOrder)
    : typeof value === 'object' && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, item]) => [key, inOrder(item)]),
        )
      : value;

/**
 * What a campaign would be made of: its texts, images, audience and budget, and what they lead to outside
 * the draft (the business's address, the Page, the form, the Pixel). Not when it was saved.
 */
export function planHashOf(plan: LaunchPlan): string {
  const { steps, adSet } = plan;
  const leads = steps.lead_collection?.data;
  const { video = null, ...ad } = steps.ad?.data ?? {};
  const parts = {
    campaign: steps.campaign?.data ?? null,
    adSet,
    // Without a video as before day 22: approvals asked for then stay as they are.
    ad: steps.ad === undefined ? null : video === null ? ad : { ...ad, video },
    leads: leads ?? null,
    page: plan.pageExternalId,
    form: plan.leadFormExternalId,
    // Only a landing page is measured with it.
    pixel: leads?.method === 'landing_page' ? plan.pixelExternalId : null,
  };
  return createHash('sha256')
    .update(JSON.stringify(inOrder(parts)))
    .digest('hex');
}

const draftChanged = () =>
  draftChangedConflict(
    'This campaign changed since it was sent. Look at it again, then submit it again.',
  );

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
    where: { id: draft.id, contentVersion: input.version, status: 'draft', deletedAt: null },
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
      format: steps.ad?.data.format ?? null,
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
    action: 'retry' | 'deleteCreated' | 'resume',
    status: Extract<CampaignStatus, 'publishing' | 'deleting'>,
    jobId: string,
    allowed: Allowed,
  ): Promise<CampaignRow> {
    const row = await loadCampaign(campaignId, tx);
    if (row === null) throw new NotFoundError();
    if (allowed.approvalId !== null) assertNotOnHold(row);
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

  /** Its start must not wait in Scheduled Tasks any more. */
  async function dropStart(tx: TenantTransaction, row: CampaignRow): Promise<void> {
    if (row.scheduledTaskId === null) return;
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
      if (draft.status !== 'draft' && !waits) throw draftTaken();
      if (draft.contentVersion !== input.version) throw draftChanged();
      if (!currencySupported(draft.adAccountCurrency)) {
        throw new ConflictError(
          `We cannot publish campaigns in ${draft.adAccountCurrency} yet. Use an ad account in another currency.`,
          { details: { reason: 'currency_not_supported' } },
        );
      }
      // First, so the answer names the month and the amounts instead of a checklist item.
      const ad = adActionOf(plan);
      if (ad !== null) await assertWithinMonthlyLimit(ad, now());
      const launch = await drafts.launchPlan(draft.id, { openPage: true });
      const failing = blockingItems(launch.checklist.items);
      if (failing.length > 0) throw checklistConflict(failing);
      if (input.planHash !== undefined && planHashOf(launch) !== input.planHash) {
        throw draftChanged();
      }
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
    input: retryInput,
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
    async check({ campaignId, liftHold = false }) {
      const row = await found(campaignId);
      if (liftHold) await assertMayLift(row, now());
      else assertNotOnHold(row);
      if (!actionsFor(row, now())[liftHold ? 'resume' : 'retry']) {
        throw campaignConflict(row.status, 'There is nothing to try again for this campaign now.');
      }
    },
    async inTransaction(tx, { campaignId, liftHold = false }, jobId, allowed) {
      const row = await takeOver(
        tx,
        campaignId,
        liftHold ? 'resume' : 'retry',
        'publishing',
        jobId,
        allowed,
      );
      // It is planned again after the checks, as a new task.
      if (row.status === 'scheduled') await dropStart(tx, row);
      await recordActivity(
        'campaign.retry_requested',
        { type: 'campaign', id: row.id },
        null,
        {
          from: row.status,
          step: row.failedStep,
          ...(onHold(row) ? { hold: row.holdKind } : {}),
        },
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
      assertNotHeldFromAi(row);
      if (!actionsFor(row, now()).deleteCreated) {
        throw campaignConflict(row.status, 'This campaign cannot be deleted here now.');
      }
    },
    async inTransaction(tx, { campaignId }, jobId, allowed) {
      const row = await takeOver(tx, campaignId, 'deleteCreated', 'deleting', jobId, allowed);
      await dropStart(tx, row);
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
