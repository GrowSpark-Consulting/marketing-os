/**
 * What the campaign files share about a stored campaign (day 19, D29): finding it, what can be done with it
 * in its status, what it may spend, and opening its draft again when it will not be published.
 */
import type {
  CampaignDeliveryStatus,
  CampaignStatus,
  ChecklistItem,
  Money,
} from '@marketing-os/contracts';
import { ConflictError, getContext, recordActivity } from '@marketing-os/core';
import type { Ad, AdCreative, AdSet, Campaign, TenantTransaction } from '@marketing-os/db';
import type { AdAction } from '../ad-guardrails.js';
import type { PlannedBudget } from '../ad-spend.js';
import { dateOf, dayIn } from './ad-metrics.js';

export const CAMPAIGN_PUBLISH_ACTION = 'meta.campaign.publish';
export const CAMPAIGN_RETRY_ACTION = 'meta.campaign.retry';
export const CAMPAIGN_DELETE_ACTION = 'meta.campaign.delete_created';
// Day 20 (D30).
export const CAMPAIGN_PAUSE_ACTION = 'meta.campaign.pause';
export const CAMPAIGN_RESUME_ACTION = 'meta.campaign.resume';
export const CAMPAIGN_BUDGET_ACTION = 'meta.campaign.budget';
export const CAMPAIGN_PAUSE_ALL_ACTION = 'meta.campaigns.pause_all';

/** Its draft is open again: a new submit makes a new campaign. */
const ENDED = ['deleted', 'not_approved'] as const satisfies readonly CampaignStatus[];
/** A job works on it. */
export const IN_PROGRESS: readonly CampaignStatus[] = [
  'publishing',
  'waiting_for_images',
  'deleting',
];
/** It stopped and waits for a person. */
export const STOPPED = [
  'failed',
  'publishing_off',
  'blocked',
  'needs_payment_method',
] as const satisfies readonly CampaignStatus[];

/** A job that has said nothing for this long is gone (it notes something before every call). */
export const CAMPAIGN_STUCK_MS = 15 * 60 * 1000;

export type CampaignRow = Campaign & {
  adSets: (AdSet & { ads: Ad[] })[];
  adCreatives: AdCreative[];
  approval: { id: string; status: string } | null;
  scheduledTask: { id: string; status: string } | null;
  pendingApproval: { id: string; status: string; actionType: string } | null;
};

export const CAMPAIGN_INCLUDE = {
  adSets: { include: { ads: true } },
  adCreatives: true,
  approval: { select: { id: true, status: true } },
  scheduledTask: { select: { id: true, status: true } },
  pendingApproval: { select: { id: true, status: true, actionType: true } },
} as const;

type Reader = Pick<TenantTransaction, 'campaign'>;

export async function loadCampaign(
  campaignId: string,
  db: Reader = getContext().db,
): Promise<CampaignRow | null> {
  return db.campaign.findFirst({ where: { id: campaignId }, include: CAMPAIGN_INCLUDE });
}

/** The campaign a submitted draft became; null when it was never submitted or is open again. */
export async function liveCampaignOf(
  draftId: string,
  db: Reader = getContext().db,
): Promise<CampaignRow | null> {
  return db.campaign.findFirst({
    where: { draftId, status: { notIn: [...ENDED] } },
    orderBy: { id: 'desc' },
    include: CAMPAIGN_INCLUDE,
  });
}

/** The one ad set, creative and ad of a campaign (more follow in a later version). */
export function partsOf(row: CampaignRow): { adSet: AdSet; creative: AdCreative; ad: Ad } {
  const adSet = row.adSets[0];
  const creative = row.adCreatives[0];
  const ad = adSet?.ads[0];
  if (adSet === undefined || creative === undefined || ad === undefined) {
    throw new Error(`Campaign ${row.id} has no ad set, creative or ad.`);
  }
  return { adSet, creative, ad };
}

/** A change of day 20 is under way; one that has said nothing for too long is not. */
export const changing = (
  row: Pick<Campaign, 'changeStatus' | 'changeRequestedAt'>,
  now: Date,
): boolean =>
  row.changeStatus === 'in_progress' &&
  now.getTime() - (row.changeRequestedAt?.getTime() ?? 0) <= CAMPAIGN_STUCK_MS;

/** A change waits in the Approvals inbox. */
export const changeWaits = (row: Pick<CampaignRow, 'pendingApproval'>): boolean =>
  row.pendingApproval?.status === 'pending';

/** No change under way or failed. */
export const NO_CHANGE = {
  changeKind: null,
  changeStatus: null,
  changeBudgetMinor: null,
  changePauseReason: null,
  changeMessage: null,
  changeNextStep: null,
  changeRequestedAt: null,
  changeRequestedByType: null,
  changeRequestedByUserId: null,
} as const;

/** Day 21 (D31): it will not run again, so a hold means nothing any more. */
const OVER: readonly CampaignStatus[] = ['ended', 'deleting', 'deleted', 'not_approved'];

/** Not on hold (pause-hold.ts). */
export const NO_HOLD = {
  holdKind: null,
  heldAt: null,
  heldByType: null,
  heldByUserId: null,
  holdReason: null,
} as const;

/** On hold: only an Owner or Admin starts it again. */
export const onHold = (row: Pick<Campaign, 'holdKind' | 'status'>): boolean =>
  row.holdKind !== null && !OVER.includes(row.status);

/**
 * It runs, or may: switched on, being switched on again, or stopped without knowing that the pause arrived.
 * This is what a pause is for.
 */
export function mayRun(row: CampaignRow): boolean {
  switch (row.status) {
    case 'active':
      return true;
    case 'paused':
      return (
        row.metaState === 'active' ||
        (row.changeKind === 'resume' && row.changeStatus === 'in_progress')
      );
    case 'failed':
    case 'publishing_off':
    case 'blocked':
    case 'needs_payment_method':
      return row.metaState === 'active';
    default:
      return false;
  }
}

/** The budget when the ad account's day began (D27: changes of one day add up). */
export const budgetAtDayStart = (row: Campaign, now: Date): number =>
  row.budgetDay !== null &&
  row.budgetDayStartMinor !== null &&
  row.budgetDay.getTime() === dateOf(dayIn(now, row.timezone)).getTime()
    ? Number(row.budgetDayStartMinor)
    : Number(row.budgetMinor);

/** What a campaign keeps when its budget changes at `now`, by whomever. */
export const budgetChanged = (row: Campaign, budgetMinor: number, now: Date) => ({
  budgetMinor: BigInt(budgetMinor),
  budgetDay: dateOf(dayIn(now, row.timezone)),
  budgetDayStartMinor: BigInt(budgetAtDayStart(row, now)),
});

export interface CampaignActionFlags {
  retry: boolean;
  deleteCreated: boolean;
  recheckPayment: boolean;
  pause: boolean;
  resume: boolean;
  editBudget: boolean;
}

/** What can be done with a campaign now. */
export function actionsFor(row: CampaignRow, now: Date): CampaignActionFlags {
  const { adSet, creative, ad } = partsOf(row);
  const stopped = (STOPPED as readonly CampaignStatus[]).includes(row.status);
  const stuck =
    IN_PROGRESS.includes(row.status) && now.getTime() - row.updatedAt.getTime() > CAMPAIGN_STUCK_MS;
  // Its start was cancelled in Scheduled Tasks, or failed there.
  const startGone =
    row.status === 'scheduled' &&
    !['scheduled', 'paused', 'running'].includes(row.scheduledTask?.status ?? '');
  const partlyDeleted = [row, adSet, creative, ad].some((o) => o.metaState === 'deleted');
  // Ran, runs, or may be partly on: a deletion here is only for what never ran.
  const busy = changing(row, now);
  const free = !busy && !changeWaits(row);
  const over = row.endsAt !== null && row.endsAt <= now;
  const ran = row.activatedAt !== null || [row, adSet, ad].some((o) => o.metaState === 'active');
  const retry =
    !busy && !partlyDeleted && (stopped || startGone || (stuck && row.status !== 'deleting'));
  const held = onHold(row);
  // Its start was paused with everything else: resuming plans it again.
  const startPaused = row.status === 'scheduled' && row.scheduledTask?.status === 'paused';
  const ranBefore = row.status === 'paused' || (held && row.status === 'active');
  return {
    retry: retry && !held,
    deleteCreated: !busy && !ran && (stopped || row.status === 'scheduled' || stuck),
    recheckPayment: !busy && !held && row.status === 'needs_payment_method',
    // Not twice at once; anything else under way is overridden.
    pause: mayRun(row) && !(busy && row.changeKind === 'pause'),
    // On hold it is the one way back, from wherever the campaign was stopped.
    resume: free && ((ranBefore && !over) || (held && (retry || startPaused))),
    editBudget: (row.status === 'active' || row.status === 'paused') && free && !over,
  };
}

export const campaignConflict = (status: CampaignStatus, message: string) =>
  new ConflictError(message, { details: { reason: 'campaign_state', status } });

/** What the campaign may spend, from its start (or `now`, when it starts at once). */
export function campaignBudget(row: Campaign, now: Date, start = row.startsAt): PlannedBudget {
  return {
    amountMinor: Number(row.budgetMinor),
    type: row.budgetType,
    start: start ?? row.activatedAt ?? now,
    end: row.endsAt,
    timezone: row.timezone,
  };
}

/** For the guardrails (D27): the campaign's whole budget, counted once. */
export const campaignAdAction = (row: Campaign, now: Date, start = row.startsAt): AdAction => ({
  adAccountExternalId: row.adAccountExternalId,
  currency: row.currency,
  budget: campaignBudget(row, now, start),
  campaignDraftId: row.draftId,
});

export const campaignMoney = (row: Campaign): Money => ({
  amountMinor: Number(row.budgetMinor),
  currency: row.currency,
});

/** Meta's `effective_status` of the ad in our words. */
export function deliveryOf(effectiveStatus: string): CampaignDeliveryStatus {
  switch (effectiveStatus) {
    case 'ACTIVE':
      return 'running';
    case 'PENDING_REVIEW':
    case 'IN_PROCESS':
    case 'PREAPPROVED':
      return 'in_review';
    case 'DISAPPROVED':
      return 'rejected';
    case 'PAUSED':
    case 'CAMPAIGN_PAUSED':
    case 'ADSET_PAUSED':
    case 'ARCHIVED':
      return 'paused';
    case 'PENDING_BILLING_INFO':
      return 'payment_needed';
    case 'WITH_ISSUES':
      return 'with_issues';
    case 'DELETED':
      return 'deleted';
    default:
      return 'unknown';
  }
}

// ---- The checklist said no -----------------------------------------------------------------------------

const CHECKLIST_NOT_READY = 'checklist_not_ready';

export function checklistConflict(items: ChecklistItem[]): ConflictError {
  const first = items[0]?.reason ?? 'Something is missing.';
  return new ConflictError(`This campaign is not ready to publish: ${first}`, {
    details: { reason: CHECKLIST_NOT_READY, items },
  });
}

const hasReason = (error: Error, reason: string): boolean =>
  error instanceof ConflictError &&
  (error.details as { reason?: unknown } | undefined)?.reason === reason;
export const isChecklistConflict = (error: Error): boolean => hasReason(error, CHECKLIST_NOT_READY);

const DRAFT_CHANGED = 'draft_changed';

/** Day 21 (D31): not what was shown on the screen, or what the approval was asked for. */
export const draftChangedConflict = (message: string) =>
  new ConflictError(message, { details: { reason: DRAFT_CHANGED } });
export const isDraftChanged = (error: Error): boolean => hasReason(error, DRAFT_CHANGED);

const ON_HOLD = 'campaign_on_hold';
export const onHoldError = (message: string) =>
  new ConflictError(message, { details: { reason: ON_HOLD } });
export const isOnHoldConflict = (error: Error): boolean => hasReason(error, ON_HOLD);

// ---- Opening the draft again ---------------------------------------------------------------------------

export async function reopenDraft(
  tx: Pick<TenantTransaction, 'campaignDraft'>,
  draftId: string,
): Promise<void> {
  await tx.campaignDraft.updateMany({
    where: { id: draftId, status: 'submitted' },
    data: { status: 'draft', version: { increment: 1 }, contentVersion: { increment: 1 } },
  });
}

/**
 * In the transaction that rejects, cancels or expires an approval: the campaign that waited for it is not
 * published, and its draft can be changed and submitted again. Nothing for other actions.
 */
export async function releaseCampaign(
  tx: TenantTransaction,
  approval: { id: string; actionType: string },
  outcome: 'rejected' | 'cancelled' | 'expired' | 'stale',
): Promise<void> {
  if (approval.actionType !== CAMPAIGN_PUBLISH_ACTION) return;
  const campaign = await tx.campaign.findFirst({
    where: { approvalId: approval.id, status: 'waiting_for_approval' },
    select: { id: true, draftId: true },
  });
  if (campaign === null) return;
  await tx.campaign.update({ where: { id: campaign.id }, data: { status: 'not_approved' } });
  await reopenDraft(tx, campaign.draftId);
  await recordActivity(
    'campaign.publish_not_approved',
    { type: 'campaign', id: campaign.id },
    null,
    { draftId: campaign.draftId, approvalId: approval.id, outcome },
    tx,
  );
}
