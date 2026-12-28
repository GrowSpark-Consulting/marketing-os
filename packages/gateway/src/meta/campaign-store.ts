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

export const CAMPAIGN_PUBLISH_ACTION = 'meta.campaign.publish';
export const CAMPAIGN_RETRY_ACTION = 'meta.campaign.retry';
export const CAMPAIGN_DELETE_ACTION = 'meta.campaign.delete_created';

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
};

export const CAMPAIGN_INCLUDE = {
  adSets: { include: { ads: true } },
  adCreatives: true,
  approval: { select: { id: true, status: true } },
  scheduledTask: { select: { id: true, status: true } },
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

/** What can be done with a campaign now. */
export function actionsFor(
  row: CampaignRow,
  now: Date,
): { retry: boolean; deleteCreated: boolean; recheckPayment: boolean } {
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
  const ran = row.activatedAt !== null || [row, adSet, ad].some((o) => o.metaState === 'active');
  return {
    retry: !partlyDeleted && (stopped || startGone || (stuck && row.status !== 'deleting')),
    deleteCreated: !ran && (stopped || row.status === 'scheduled' || stuck),
    recheckPayment: row.status === 'needs_payment_method',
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

export const isChecklistConflict = (error: Error): boolean =>
  error instanceof ConflictError &&
  (error.details as { reason?: unknown } | undefined)?.reason === CHECKLIST_NOT_READY;

// ---- Opening the draft again ---------------------------------------------------------------------------

export async function reopenDraft(
  tx: Pick<TenantTransaction, 'campaignDraft'>,
  draftId: string,
): Promise<void> {
  await tx.campaignDraft.updateMany({
    where: { id: draftId, status: 'submitted' },
    data: { status: 'draft', version: { increment: 1 } },
  });
}

/**
 * In the transaction that rejects, cancels or expires an approval: the campaign that waited for it is not
 * published, and its draft can be changed and submitted again. Nothing for other actions.
 */
export async function releaseCampaign(
  tx: TenantTransaction,
  approval: { id: string; actionType: string },
  outcome: 'rejected' | 'cancelled' | 'expired',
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
