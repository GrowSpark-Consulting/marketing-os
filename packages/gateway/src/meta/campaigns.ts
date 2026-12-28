/**
 * Submitting a draft and following its campaign (Week 3 plan day 19; V1 plan 3.1, 9.7; D29). Contract:
 * packages/contracts/src/shared/campaigns.ts. Works on the business of the current request; the API route
 * checks the role first. Nothing is sent to Meta here but one read (recheck-payment): the actions go through
 * the gateway (campaign-actions.ts, campaign-changes.ts) and the work is the worker's (campaign-publish.ts,
 * campaign-control.ts). Day 20 (D30): the numbers, the warnings, pause, resume and budget. Day 21 (D31):
 * campaigns on hold, and submitting the version that was on the screen.
 */
import {
  CAMPAIGN_OUTSIDE_FIELDS,
  CAMPAIGN_PUBLISH_STEPS,
  type Campaign as CampaignView,
  type CampaignPublishStep,
  type CampaignStatus,
  type CampaignSummary,
  type CampaignWarning,
  type PauseAllCampaignsResponse,
  type UpdateCampaignBudgetRequest,
} from '@marketing-os/contracts';
import { checkAdAccount, readAdAccount } from '@marketing-os/connector-meta';
import {
  ConflictError,
  getContext,
  NotFoundError,
  recordActivity,
  ValidationError,
} from '@marketing-os/core';
import { userNames } from '../approvals.js';
import type { Gateway } from '../gateway.js';
import { moneyText } from '../ad-spend.js';
import { readResults, resultsView, type ResultDays } from './ad-metrics.js';
import { assertChangeable } from './campaign-changes.js';
import {
  actionsFor,
  CAMPAIGN_BUDGET_ACTION,
  CAMPAIGN_DELETE_ACTION,
  CAMPAIGN_INCLUDE,
  CAMPAIGN_PAUSE_ACTION,
  CAMPAIGN_PAUSE_ALL_ACTION,
  CAMPAIGN_PUBLISH_ACTION,
  CAMPAIGN_RESUME_ACTION,
  CAMPAIGN_RETRY_ACTION,
  campaignConflict,
  campaignMoney,
  changing,
  deliveryOf,
  draftChangedConflict,
  IN_PROGRESS,
  liveCampaignOf,
  loadCampaign,
  onHold,
  partsOf,
  STOPPED,
  type CampaignRow,
} from './campaign-store.js';
import { planHashOf } from './campaign-actions.js';
import type { CampaignDrafts } from './campaign-drafts.js';
import type { MetaConnections } from './connections.js';
import { metaCallError, metaNotConfigured } from './errors.js';
import { NO_SPENDING_LIMIT } from './launch-checklist.js';
import { limitUse } from './monthly-limit.js';
import { assertMayLift, assertNotOnHold, holdView } from './pause-hold.js';

export interface CampaignListQuery extends ResultDays {
  cursor?: string | undefined;
  limit: number;
  status?: CampaignStatus | undefined;
}

export interface Campaigns {
  /** `version`: the draft's as it was shown; left out, the draft as it is now. */
  submit(
    draftId: string,
    input: { reason?: string | undefined; version?: number | undefined },
  ): Promise<CampaignView>;
  /** 404 before the body is read (rule 4). */
  assertDraftExists(draftId: string): Promise<void>;
  list(query: CampaignListQuery): Promise<{
    data: CampaignSummary[];
    nextCursor: string | null;
    warnings: CampaignWarning[];
  }>;
  /** 404 before the query or body is read (rule 4). */
  assertExists(campaignId: string): Promise<void>;
  get(campaignId: string, days?: ResultDays): Promise<CampaignView>;
  retry(campaignId: string): Promise<CampaignView>;
  deleteCreated(campaignId: string): Promise<CampaignView>;
  recheckPayment(campaignId: string): Promise<CampaignView>;
  // Day 20. `reason`: why; the AI must say it.
  pause(campaignId: string, reason?: string): Promise<CampaignView>;
  resume(campaignId: string, reason?: string): Promise<CampaignView>;
  setBudget(
    campaignId: string,
    input: UpdateCampaignBudgetRequest,
    reason?: string,
  ): Promise<CampaignView>;
  /** `adAccountExternalId` null: every ad account. */
  pauseAll(adAccountExternalId: string | null): Promise<PauseAllCampaignsResponse>;
}

export interface CampaignsOptions {
  gateway: Pick<Gateway, 'execute'>;
  drafts: Pick<CampaignDrafts, 'launchPlan'>;
  /** Null on a server without a Meta app: recheck-payment answers 503. */
  connections: Pick<MetaConnections, 'withMeta'> | null;
  now?: () => Date;
}

const iso = (at: Date | null) => at?.toISOString() ?? null;

const PAUSED_TEXT = {
  person: 'Paused.',
  ai: 'Paused: the AI asked for it, and it was approved.',
  monthly_limit:
    'Paused: the ad account reached its monthly spend limit. Raise the limit or wait for next month, then resume it.',
  outside: 'Paused in Meta Ads Manager.',
} as const;

function statusTextOf(row: CampaignRow, now: Date): string {
  if (changing(row, now)) {
    switch (row.changeKind) {
      case 'pause':
        return 'Being paused on Facebook.';
      case 'resume':
        return 'Checked again, then switched on.';
      case 'budget':
        return 'The new budget is on its way to Facebook.';
      case null:
        break;
    }
  }
  switch (row.status) {
    case 'waiting_for_approval':
      return 'Waiting for an Owner or Admin to approve it.';
    case 'publishing':
      return row.publishStep === 'ad'
        ? 'Doing the last checks before it is switched on.'
        : 'Being created on Facebook. Everything stays paused until it is complete.';
    case 'waiting_for_images':
      return partsOf(row).creative.format === 'single_video'
        ? 'Waiting until Facebook has prepared the video. It goes on by itself.'
        : 'Waiting for the images to reach Facebook.';
    case 'publishing_off':
      return 'Publishing is switched off for this workspace.';
    case 'failed':
      return 'Publishing stopped. Nothing is running.';
    case 'needs_payment_method':
      return 'Ready and paused: the ad account needs a payment method.';
    case 'blocked':
      return 'Ready and paused: a last check stopped it.';
    case 'scheduled':
      switch (row.scheduledTask?.status) {
        case 'paused':
          return 'Ready. Its start is paused in Scheduled Tasks.';
        case 'cancelled':
          return 'Ready and paused: its start was cancelled in Scheduled Tasks.';
        case 'failed':
          return 'Ready and paused: its start failed.';
        default:
          return 'Ready. It starts by itself on its start date.';
      }
    case 'active':
      if (onHold(row)) return 'On hold here, but it may be running on Facebook. Pause it again.';
      switch (row.deliveryStatus === null ? null : deliveryOf(row.deliveryStatus)) {
        case 'running':
          return 'Running.';
        case 'rejected':
          return 'Facebook rejected the ad.';
        case 'payment_needed':
          return 'Switched on. Facebook waits for a payment.';
        case 'with_issues':
          return 'Switched on, but Facebook reports a problem with the ad.';
        case 'paused':
          return 'Paused on Facebook.';
        case 'deleted':
          return 'Deleted on Facebook.';
        default:
          return 'Switched on. Facebook reviews the ad first, usually within a day.';
      }
    case 'paused':
      return PAUSED_TEXT[row.pausedReason ?? 'person'];
    case 'ended':
      return row.metaState === 'deleted' ? 'Deleted in Meta Ads Manager.' : 'Ended.';
    case 'deleting':
      return 'Being deleted on Facebook.';
    case 'deleted':
      return 'Deleted on Facebook before it ran. The draft is open again.';
    case 'not_approved':
      return 'Not approved. The draft is open again.';
  }
}

/** The change under way or failed; one that has said nothing for too long counts as failed. */
function changeOf(row: CampaignRow, now: Date): NonNullable<CampaignSummary['change']> | null {
  if (row.changeKind === null || row.changeStatus === null) return null;
  const base = {
    kind: row.changeKind,
    budget:
      row.changeBudgetMinor === null
        ? null
        : { amountMinor: Number(row.changeBudgetMinor), currency: row.currency },
  };
  if (changing(row, now)) return { ...base, status: 'in_progress', message: null, nextStep: null };
  const late = row.changeStatus === 'in_progress';
  return {
    ...base,
    status: 'failed',
    message: late ? 'This took too long.' : row.changeMessage,
    nextStep: late
      ? row.changeKind === 'pause'
        ? 'Pause it again, or pause it in Meta Ads Manager.'
        : 'Try it again.'
      : row.changeNextStep,
  };
}

const CHANGE_OF_ACTION: Readonly<Record<string, NonNullable<CampaignSummary['change']>['kind']>> = {
  [CAMPAIGN_PAUSE_ACTION]: 'pause',
  [CAMPAIGN_RESUME_ACTION]: 'resume',
  [CAMPAIGN_BUDGET_ACTION]: 'budget',
};
function pendingOf(row: CampaignRow): CampaignSummary['pendingApproval'] {
  const { pendingApproval: approval } = row;
  const change = approval === null ? undefined : CHANGE_OF_ACTION[approval.actionType];
  return approval?.status === 'pending' && change !== undefined
    ? { id: approval.id, change }
    : null;
}

type Results = Awaited<ReturnType<typeof readResults>>;

function toSummary(
  row: CampaignRow,
  results: Results,
  names: ReadonlyMap<string, string>,
  now: Date,
): CampaignSummary {
  return {
    id: row.id,
    draftId: row.draftId,
    name: row.name,
    status: row.status,
    statusText: statusTextOf(row, now),
    inProgress: IN_PROGRESS.includes(row.status) || changing(row, now),
    goal: row.goal as CampaignSummary['goal'],
    adAccount: {
      externalId: row.adAccountExternalId,
      name: row.adAccountName,
      currency: row.currency,
      timezone: row.timezone,
    },
    budget: campaignMoney(row),
    budgetType: row.budgetType,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    delivery:
      row.deliveryStatus === null || row.deliveryCheckedAt === null
        ? null
        : {
            status: deliveryOf(row.deliveryStatus),
            checkedAt: row.deliveryCheckedAt.toISOString(),
          },
    results: resultsView(results.get(row.metaCampaignId ?? ''), row.currency),
    pausedReason: row.status === 'paused' ? (row.pausedReason ?? 'person') : null,
    change: changeOf(row, now),
    pendingApproval: pendingOf(row),
    outsideChange:
      row.changedOutsideAt === null
        ? null
        : {
            at: row.changedOutsideAt.toISOString(),
            fields: CAMPAIGN_OUTSIDE_FIELDS.filter((f) => row.changedOutsideFields.includes(f)),
          },
    hold: holdView(row, names),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function progressOf(row: CampaignRow): CampaignView['progress'] {
  const last = row.publishStep === null ? -1 : CAMPAIGN_PUBLISH_STEPS.indexOf(row.publishStep);
  return CAMPAIGN_PUBLISH_STEPS.map((step, i) => ({
    step,
    status: i <= last ? 'done' : step === row.failedStep ? 'failed' : 'waiting',
  }));
}

/** Nothing of these runs, or will: no warnings for their ad account. */
const OVER: readonly CampaignStatus[] = ['ended', 'deleted', 'not_approved'];

export function createCampaigns(options: CampaignsOptions): Campaigns {
  const now = options.now ?? (() => new Date());
  const db = () => getContext().db;

  /** Per ad account that has campaigns: what to do before money is lost. */
  async function warningsOf(
    accounts: readonly Pick<
      CampaignRow,
      'adAccountExternalId' | 'adAccountName' | 'currency' | 'timezone'
    >[],
  ): Promise<CampaignWarning[]> {
    const assets = await db().connectedAsset.findMany({
      where: {
        kind: 'ad_account',
        externalId: { in: accounts.map((a) => a.adAccountExternalId) },
      },
      select: { externalId: true, spendCapMinor: true },
    });
    const warnings: CampaignWarning[] = [];
    for (const account of accounts) {
      const adAccount = { externalId: account.adAccountExternalId, name: account.adAccountName };
      const use = await limitUse(account, now());
      if (use !== null && (use.reached || use.near !== null)) {
        const amounts = `${account.adAccountName} has spent ${moneyText(use.spent)} of its ${moneyText(use.limit)} monthly limit.`;
        warnings.push(
          use.reached
            ? {
                code: 'monthly_limit_reached',
                adAccount,
                message: `${amounts} Its campaigns are paused.`,
                nextStep:
                  'An Owner or Admin can raise the limit. Then resume the campaigns, or wait for next month.',
              }
            : {
                code: 'monthly_limit_near',
                adAccount,
                message: amounts,
                nextStep:
                  'When it is reached, its campaigns are paused. An Owner or Admin can raise the limit.',
              },
        );
      }
      const asset = assets.find((a) => a.externalId === account.adAccountExternalId);
      if (asset?.spendCapMinor === null) {
        warnings.push({ code: 'no_account_spending_limit', adAccount, ...NO_SPENDING_LIMIT });
      }
    }
    return warnings;
  }

  async function toView(row: CampaignRow, days: ResultDays = {}): Promise<CampaignView> {
    const { adSet, creative, ad } = partsOf(row);
    const [names, results, warnings] = await Promise.all([
      userNames(
        [row.requestedByUserId, row.approvedByUserId, row.heldByUserId].filter(
          (id): id is string => id !== null,
        ),
      ),
      readResults([row.id], ['campaign', 'ad_set', 'ad'], days),
      OVER.includes(row.status) ? [] : warningsOf([row]),
    ]);
    const part = (
      own: { id: string; name: string; deliveryStatus: string | null },
      metaId: string | null,
    ) => ({
      id: own.id,
      name: own.name,
      metaId,
      delivery: own.deliveryStatus === null ? null : deliveryOf(own.deliveryStatus),
      results: resultsView(results.get(metaId ?? ''), row.currency),
    });
    const nameOf = (id: string | null) => (id === null ? null : (names.get(id) ?? null));
    const stopped = (STOPPED as readonly CampaignStatus[]).includes(row.status);
    return {
      ...toSummary(row, results, names, now()),
      adSets: row.adSets.map((set) => ({
        ...part(set, set.metaAdSetId),
        ads: set.ads.map((one) => part(one, one.metaAdId)),
      })),
      warnings,
      budgetLevel: row.budgetLevel,
      progress: progressOf(row),
      problem:
        stopped && row.problemCode !== null
          ? {
              step: row.failedStep ?? ('images' satisfies CampaignPublishStep),
              code: row.problemCode as NonNullable<CampaignView['problem']>['code'],
              message: row.problemMessage ?? '',
              nextStep: row.problemNextStep ?? '',
            }
          : null,
      actions: actionsFor(row, now()),
      meta: {
        campaignId: row.metaCampaignId,
        adSetId: adSet.metaAdSetId,
        creativeId: creative.metaCreativeId,
        adId: ad.metaAdId,
      },
      destinationUrl: creative.destinationUrl,
      requestedBy: {
        type: row.requestedByType,
        userId: row.requestedByUserId,
        name: nameOf(row.requestedByUserId),
      },
      reason: row.reason,
      approval:
        row.approval === null
          ? null
          : {
              id: row.approval.id,
              status: row.approval.status as NonNullable<CampaignView['approval']>['status'],
            },
      approvedBy:
        row.approvedByUserId === null
          ? null
          : { userId: row.approvedByUserId, name: nameOf(row.approvedByUserId) },
      approvedAt: iso(row.approvedAt),
      selfApproved: row.selfApproved,
      scheduledTaskId: row.scheduledTaskId,
      activatedAt: iso(row.activatedAt),
    };
  }

  async function found(campaignId: string): Promise<CampaignRow> {
    const row = await loadCampaign(campaignId);
    if (row === null) throw new NotFoundError();
    return row;
  }

  async function findDraft(draftId: string) {
    const draft = await db().campaignDraft.findFirst({
      where: { id: draftId, deletedAt: null },
      select: { id: true, status: true, contentVersion: true },
    });
    if (draft === null) throw new NotFoundError();
    return draft;
  }

  /** Retry or delete, once: a second click while it is under way answers with the campaign as it is. */
  async function act(
    campaignId: string,
    action: 'retry' | 'deleteCreated',
    done: readonly CampaignStatus[],
  ): Promise<CampaignView> {
    const row = await found(campaignId);
    if (action === 'retry' && !done.includes(row.status)) assertNotOnHold(row);
    if (!actionsFor(row, now())[action]) {
      if (done.includes(row.status)) return toView(row);
      throw campaignConflict(
        row.status,
        action === 'retry'
          ? 'There is nothing to try again for this campaign now.'
          : 'This campaign cannot be deleted here now.',
      );
    }
    try {
      await options.gateway.execute({
        type: action === 'retry' ? CAMPAIGN_RETRY_ACTION : CAMPAIGN_DELETE_ACTION,
        input: { campaignId: row.id },
      });
    } catch (error) {
      const latest = await found(campaignId);
      if (error instanceof ConflictError && done.includes(latest.status)) return toView(latest);
      throw error;
    }
    return toView(await found(campaignId));
  }

  /** Queued, or waiting for approval: the campaign says which. */
  async function change(
    row: CampaignRow,
    type: string,
    input: object,
    reason: string | undefined,
  ): Promise<CampaignView> {
    await options.gateway.execute({ type, input, reason: reason ?? null });
    return toView(await found(row.id));
  }

  const service: Campaigns = {
    async assertDraftExists(draftId) {
      await findDraft(draftId);
    },

    async submit(draftId, { reason, version }) {
      const draft = await findDraft(draftId);
      if (version !== undefined && version !== draft.contentVersion) {
        throw draftChangedConflict(
          'This campaign was changed since you opened it. Load it again, check it, then submit it.',
        );
      }
      const existing = draft.status === 'submitted' ? await liveCampaignOf(draftId) : null;
      if (existing !== null) return toView(existing);
      const plan = await options.drafts.launchPlan(draftId, { openPage: false });
      try {
        await options.gateway.execute({
          type: CAMPAIGN_PUBLISH_ACTION,
          input: { draftId, version: draft.contentVersion, planHash: planHashOf(plan) },
          reason: reason ?? null,
        });
      } catch (error) {
        // Submitted twice at the same moment: the one that won is the answer for both.
        const won = error instanceof ConflictError ? await liveCampaignOf(draftId) : null;
        if (won !== null) return toView(won);
        throw error;
      }
      const campaign = await liveCampaignOf(draftId);
      if (campaign === null) throw new NotFoundError();
      return toView(campaign);
    },

    async list(query) {
      const rows = await db().campaign.findMany({
        where: {
          ...(query.status === undefined ? {} : { status: query.status }),
          ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
        },
        include: CAMPAIGN_INCLUDE,
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const [results, names, accounts] = await Promise.all([
        readResults(
          page.map((row) => row.id),
          ['campaign'],
          query,
        ),
        userNames(page.flatMap((row) => row.heldByUserId ?? [])),
        db().campaign.findMany({
          where: { status: { notIn: [...OVER] } },
          distinct: ['adAccountExternalId'],
          orderBy: [{ adAccountExternalId: 'asc' }, { id: 'desc' }],
          select: {
            adAccountExternalId: true,
            adAccountName: true,
            currency: true,
            timezone: true,
          },
        }),
      ]);
      return {
        data: page.map((row) => toSummary(row, results, names, now())),
        warnings: await warningsOf(accounts),
        nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
      };
    },

    async assertExists(campaignId) {
      await found(campaignId);
    },
    get: async (campaignId, days) => toView(await found(campaignId), days),

    retry: (campaignId) => act(campaignId, 'retry', ['publishing', 'waiting_for_images']),
    deleteCreated: (campaignId) => act(campaignId, 'deleteCreated', ['deleting', 'deleted']),

    async recheckPayment(campaignId) {
      const row = await found(campaignId);
      if (row.status !== 'needs_payment_method') {
        // Pressed twice: the first one found it.
        if (row.status === 'publishing') return toView(row);
        throw campaignConflict(row.status, 'This campaign does not wait for a payment method.');
      }
      assertNotOnHold(row);
      if (options.connections === null) throw metaNotConfigured();
      const account = checkAdAccount(
        await options.connections
          .withMeta((token, client) => readAdAccount(client, token, row.adAccountExternalId))
          .catch((error: unknown) => {
            throw metaCallError(error);
          }),
      );
      // Null: we may not see it. The check before switching on treats that the same way.
      const there = account.hasPaymentMethod !== false;
      await recordActivity('campaign.payment_rechecked', { type: 'campaign', id: row.id }, null, {
        found: there,
      });
      return there ? service.retry(campaignId) : toView(row);
    },

    async pause(campaignId, reason) {
      const row = await found(campaignId);
      if (!actionsFor(row, now()).pause) {
        // Pressed twice, or paused meanwhile.
        if (row.status === 'paused' || (row.changeKind === 'pause' && changing(row, now()))) {
          return toView(row);
        }
        throw campaignConflict(row.status, 'This campaign is not running.');
      }
      return change(row, CAMPAIGN_PAUSE_ACTION, { campaignId }, reason);
    },

    async resume(campaignId, reason) {
      const row = await found(campaignId);
      const held = onHold(row);
      if (
        (row.status === 'active' && !held) ||
        (row.changeKind === 'resume' && changing(row, now()))
      ) {
        return toView(row);
      }
      if (held) {
        await assertMayLift(row, now());
        // Pressed twice: what was stopped is being made again.
        if (['publishing', 'waiting_for_images'].includes(row.status)) return toView(row);
      }
      assertChangeable(row, 'resume', now());
      return row.status === 'paused' || row.status === 'active'
        ? change(row, CAMPAIGN_RESUME_ACTION, { campaignId }, reason)
        : change(row, CAMPAIGN_RETRY_ACTION, { campaignId, liftHold: true }, reason);
    },

    async setBudget(campaignId, { budget }, reason) {
      const row = await found(campaignId);
      if (budget.currency !== row.currency) {
        throw new ValidationError('The budget is invalid.', {
          details: {
            issues: [
              {
                path: 'budget.currency',
                code: 'other_currency',
                message: `Give the budget in ${row.currency}, the currency of this ad account.`,
              },
            ],
          },
        });
      }
      assertChangeable(row, 'editBudget', now());
      const fromMinor = Number(row.budgetMinor);
      if (budget.amountMinor === fromMinor) return toView(row);
      return change(
        row,
        CAMPAIGN_BUDGET_ACTION,
        { campaignId, fromMinor, toMinor: budget.amountMinor },
        reason,
      );
    },

    async pauseAll(adAccountExternalId) {
      const result = await options.gateway.execute({
        type: CAMPAIGN_PAUSE_ALL_ACTION,
        input: { adAccountExternalId },
      });
      if (result.outcome !== 'queued') return { campaignIds: [] };
      const rows = await db().campaign.findMany({
        where: { jobId: result.jobId },
        select: { id: true },
        orderBy: { id: 'desc' },
      });
      return { campaignIds: rows.map((row) => row.id) };
    },
  };
  return service;
}
