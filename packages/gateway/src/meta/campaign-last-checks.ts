/**
 * What has to be true at the moment a campaign is switched on (days 19 and 20; D29, D30): on a publish, on a
 * retry however late, at a scheduled start and on a resume. One place, so no way to "on" goes around it.
 */
import type { CampaignStatus, ChecklistItemKey } from '@marketing-os/contracts';
import { checkAdAccount, readAdAccount } from '@marketing-os/connector-meta';
import { assertWithinMonthlyLimit } from '../ad-guardrails.js';
import { GatewayRefusal } from '../refusal.js';
import { refreshAccountSpend } from './ad-metrics.js';
import type { CampaignDrafts } from './campaign-drafts.js';
import {
  checklistProblem,
  PROBLEMS,
  resumeProblem,
  spendProblem,
  type Problem,
} from './campaign-problems.js';
import { campaignAdAction, type CampaignRow, type STOPPED } from './campaign-store.js';
import type { MetaConnections } from './connections.js';
import { blockingItems } from './launch-checklist.js';

/** A decision to stop here, as opposed to an error. */
export class Stop extends Error {
  constructor(
    readonly status: (typeof STOPPED)[number],
    readonly problem: Problem,
  ) {
    super(problem.code);
  }
}

/** The monthly limit (D27) as it is now, which the checklist would only name as "not ready". */
export async function checkSpend(
  row: CampaignRow,
  at: Date,
  status: Extract<CampaignStatus, 'failed' | 'blocked'>,
): Promise<void> {
  try {
    await assertWithinMonthlyLimit(campaignAdAction(row, at), at);
  } catch (error) {
    if (!(error instanceof GatewayRefusal)) throw error;
    throw new Stop(status, spendProblem(error.error.message));
  }
}

export interface LastChecksOptions {
  connections: Pick<MetaConnections, 'withMeta'>;
  drafts: Pick<CampaignDrafts, 'launchPlan'>;
  /** The global AI pause. */
  aiPaused: () => Promise<boolean>;
  now: () => Date;
}

/** The ad account read live from Meta: allowed to run ads, with a payment method. */
async function checkAccount(options: LastChecksOptions, row: CampaignRow): Promise<void> {
  const account = checkAdAccount(
    await options.connections.withMeta((token, client) =>
      readAdAccount(client, token, row.adAccountExternalId),
    ),
  );
  if (account.cannotRunReason !== null && account.cannotRunReason !== 'no_payment_method') {
    throw new Stop('blocked', {
      code: 'ad_account_cannot_run',
      message: account.metaReasonText ?? 'Facebook does not let this ad account run ads.',
      nextStep: `${account.nextStep ?? 'Check the ad account in Ads Manager.'} Then retry.`,
    });
  }
  if (account.hasPaymentMethod === false) {
    throw new Stop('needs_payment_method', PROBLEMS.noPaymentMethod);
  }
}

/** Before a publish switches on, or plans its start (`startsLater`). Throws a Stop. */
export async function publishChecks(
  options: LastChecksOptions,
  row: CampaignRow,
  startsLater: boolean,
): Promise<void> {
  const at = options.now();
  if (row.approvedAt === null) throw new Error(`Campaign ${row.id} was never approved.`);
  if (row.endsAt !== null && row.endsAt <= at) throw new Stop('blocked', PROBLEMS.endPassed);
  await refreshAccountSpend(options.connections.withMeta, row, at);
  await checkSpend(row, at, 'blocked');
  const plan = await options.drafts.launchPlan(row.draftId, {
    openPage: true,
    startsAt: row.startsAt,
  });
  const failing = blockingItems(plan.checklist.items);
  if (failing.length > 0) throw new Stop('blocked', checklistProblem(failing));
  await checkAccount(options, row);
  if (!startsLater && row.requestedByType === 'ai' && (await options.aiPaused())) {
    throw new Stop('blocked', PROBLEMS.aiPaused);
  }
}

/**
 * What can have changed since it was published. The rest of the list is about the draft (its texts, images
 * and first budget), which is on Meta as it is; the monthly limit is checked with the campaign's own budget.
 */
const CHECKED_AGAIN: ReadonlySet<ChecklistItemKey> = new Set([
  'ad_account',
  'spend_limit_set',
  'facebook_page',
  'pixel',
  'privacy_link',
  'landing_page',
]);

/** Before a paused campaign is switched on again (day 20, D30). Throws a Stop. */
export async function resumeChecks(options: LastChecksOptions, row: CampaignRow): Promise<void> {
  const at = options.now();
  if (row.endsAt !== null && row.endsAt <= at) throw new Stop('blocked', PROBLEMS.endPassedLater);
  await refreshAccountSpend(options.connections.withMeta, row, at);
  await checkSpend(row, at, 'blocked');
  const plan = await options.drafts.launchPlan(row.draftId, {
    openPage: true,
    startsAt: row.startsAt ?? row.activatedAt,
  });
  const failing = blockingItems(plan.checklist.items).filter((i) => CHECKED_AGAIN.has(i.key));
  if (failing.length > 0) throw new Stop('blocked', resumeProblem(failing));
  const [issue] = plan.leadIssues;
  if (issue !== undefined) {
    throw new Stop('blocked', {
      code: 'checklist_not_ready',
      message: `The way this campaign collects leads does not work any more: ${issue.message}`,
      nextStep: 'Make a new campaign with a lead form or page that works.',
    });
  }
  await checkAccount(options, row);
  if (row.changeRequestedByType === 'ai' && (await options.aiPaused())) {
    throw new Stop('blocked', PROBLEMS.aiPaused);
  }
}
