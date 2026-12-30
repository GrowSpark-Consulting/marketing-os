/**
 * MSW handlers for submitted campaigns (contracts shared/campaigns.ts; D29, D30, D31), part of the `campaigns`
 * group, with the scheduled task that starts one. Texts and rules follow packages/gateway/src/meta/campaigns.ts,
 * campaign-problems.ts and pause-hold.ts.
 *
 * Publishing is switched off, as it is everywhere for now: a submitted campaign ends as
 * `publishing_off`, and nothing is made on Facebook. NEXT_PUBLIC_MOCK_PUBLISHING=1 (or
 * setMockPublishing in a test) plays the whole publish. The time that passed decides how far it is, so
 * a campaign moves on whenever it is read.
 */
import {
  CAMPAIGN_PUBLISH_STEPS,
  campaignListSchema,
  campaignSchema,
  getCampaignQuerySchema,
  listCampaignsQuerySchema,
  pauseAllCampaignsRequestSchema,
  pauseAllCampaignsResponseSchema,
  scheduledTaskSchema,
  updateCampaignBudgetRequestSchema,
  type AdSpendConflictDetails,
  type Campaign,
  type CampaignDraft,
  type CampaignHold,
  type CampaignHoldKind,
  type CampaignStatus,
  type CampaignChangeKind,
  type CampaignSummary,
  type CampaignWarning,
  type MetaDashboardCampaign,
  type Money,
  type ScheduledTask,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { formatMoney } from '@/lib/format';
import {
  authenticate,
  idempotent,
  requireBusiness,
  requirePermission,
  type Auth,
} from './accounts';
import { getMockApprovals } from './approvals';
import { actorFor } from './brain-state';
import { resultsOf, spentThisMonth, type MockResultDay } from './campaign-results';
import type { MockCampaignDraft } from './campaigns';
import { getMockMetaAssets } from './connections';
import { pageOf } from './contacts-state';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness, type MockDb } from './db';
import { getMockNotifications } from './notifications';
import { MockApiError, handle, notFound, ok, parseInput, readBody } from './respond';
import { getMockSpendLimit } from './spend-limits';

const CAMPAIGNS = `${API_BASE_URL}/api/v1/businesses/:businessId/campaigns`;
const TASK = `${API_BASE_URL}/api/v1/businesses/:businessId/scheduled-tasks/:taskId`;
/** How long one step takes. */
export const MOCK_STEP_MS = 1_500;

export type MockCampaign = Pick<
  Campaign,
  | 'id'
  | 'draftId'
  | 'name'
  | 'status'
  | 'goal'
  | 'adAccount'
  | 'budget'
  | 'budgetType'
  | 'budgetLevel'
  | 'startsAt'
  | 'endsAt'
  | 'delivery'
  | 'problem'
  | 'destinationUrl'
  | 'requestedBy'
  | 'reason'
  | 'approvedBy'
  | 'approvedAt'
  | 'selfApproved'
  | 'scheduledTaskId'
  | 'activatedAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  businessId: string;
  approvalId: string | null;
  /** Steps done so far, 0 to 6. */
  done: number;
  /** While work goes on: when it began, and how far it was then. */
  working: { since: number; from: number } | null;
} & Partial<
    Pick<CampaignSummary, 'pausedReason' | 'change' | 'pendingApproval' | 'outsideChange' | 'hold'>
  > & {
    /** When the change under way was sent; without it, Facebook does not answer. */
    changeSince?: number | null;
    /** The budget that waits for approval. */
    pendingBudget?: Money | null;
    /** The budget when `day` began in the ad account's timezone, kept from the first change of that day. */
    budgetDayStart?: { day: string; amountMinor: number } | null;
    /** The start in Scheduled Tasks is paused. */
    startPaused?: boolean;
    resultDays?: MockResultDay[];
    /** When Facebook's numbers were read. */
    syncedAt?: string | null;
    /** What only the Meta dashboard says about it. */
    onDashboard?: Partial<Pick<MetaDashboardCampaign, 'pacing' | 'fatigue' | 'frequencyLast7Days'>>;
  };
type MockDbWithCampaigns = MockDb & {
  campaigns?: MockCampaign[];
  campaignDrafts?: MockCampaignDraft[];
  publishingOn?: boolean;
};

export function getMockCampaigns(db: MockDb): MockCampaign[] {
  return ((db as MockDbWithCampaigns).campaigns ??= []);
}
export function setMockPublishing(db: MockDb, on: boolean): void {
  (db as MockDbWithCampaigns).publishingOn = on;
}
const isPublishingOn = (db: MockDb) =>
  (db as MockDbWithCampaigns).publishingOn ?? process.env.NEXT_PUBLIC_MOCK_PUBLISHING === '1';

const IN_PROGRESS: readonly CampaignStatus[] = ['publishing', 'waiting_for_images', 'deleting'];
const STOPPED: readonly CampaignStatus[] = [
  'failed',
  'publishing_off',
  'blocked',
  'needs_payment_method',
];
/** Switched on last: until then everything is paused. */
const LAST_CHECKS = CAMPAIGN_PUBLISH_STEPS.length - 1;

/** It will not run again, so a hold means nothing any more. */
const OVER: readonly CampaignStatus[] = ['ended', 'deleting', 'deleted', 'not_approved'];

const HOLD_WHY: Readonly<Record<CampaignHoldKind, string>> = {
  pause_all: '"Pause all campaigns" stopped it.',
  monthly_limit: 'The ad account reached its monthly spend limit.',
};
const HOLD_LIFT: Readonly<Record<CampaignHoldKind, string>> = {
  pause_all: 'An Owner or Admin has to resume it.',
  monthly_limit:
    'Raise the limit or wait for the new month. Then an Owner or Admin has to resume it.',
};
/** A hold as the API sends it. */
export const mockHold = (
  kind: CampaignHoldKind,
  by: CampaignHold['by'] = { type: 'system', userId: null, name: null },
): CampaignHold => ({
  kind,
  at: new Date().toISOString(),
  by,
  reason: `${HOLD_WHY[kind]} ${HOLD_LIFT[kind]}`,
});
const holdOf = ({ hold, status }: MockCampaign): CampaignHold | null =>
  OVER.includes(status) ? null : (hold ?? null);
const onHoldConflict = ({ kind }: CampaignHold) =>
  new MockApiError(
    409,
    'CONFLICT',
    `This campaign is on hold. ${HOLD_WHY[kind]} ${HOLD_LIFT[kind]}`,
    { reason: 'campaign_on_hold' },
  );
function assertNotOnHold(row: MockCampaign): void {
  const hold = holdOf(row);
  if (hold !== null) throw onHoldConflict(hold);
}

const isChanging = ({ change }: MockCampaign) => change?.status === 'in_progress';
const CHANGE_TEXT: Readonly<Record<CampaignChangeKind, string>> = {
  pause: 'Being paused on Facebook.',
  resume: 'Checked again, then switched on.',
  budget: 'The new budget is on its way to Facebook.',
};
const PAUSED_TEXT: Readonly<Record<NonNullable<CampaignSummary['pausedReason']>, string>> = {
  person: 'Paused.',
  ai: 'Paused: the AI asked for it, and it was approved.',
  monthly_limit:
    'Paused: the ad account reached its monthly spend limit. Raise the limit or wait for next month, then resume it.',
  outside: 'Paused in Meta Ads Manager.',
};

function statusTextOf(row: MockCampaign): string {
  const { status, done, delivery, change } = row;
  if (change?.status === 'in_progress') return CHANGE_TEXT[change.kind];
  switch (status) {
    case 'waiting_for_approval':
      return 'Waiting for an Owner or Admin to approve it.';
    case 'publishing':
      return done === LAST_CHECKS
        ? 'Doing the last checks before it is switched on.'
        : 'Being created on Facebook. Everything stays paused until it is complete.';
    case 'waiting_for_images':
      return 'Waiting for the images to reach Facebook.';
    case 'publishing_off':
      return 'Publishing is switched off for this workspace.';
    case 'failed':
      return 'Publishing stopped. Nothing is running.';
    case 'needs_payment_method':
      return 'Ready and paused: the ad account needs a payment method.';
    case 'blocked':
      return 'Ready and paused: a last check stopped it.';
    case 'scheduled':
      return row.startPaused === true
        ? 'Ready. Its start is paused in Scheduled Tasks.'
        : 'Ready. It starts by itself on its start date.';
    case 'active':
      if (holdOf(row) !== null) {
        return 'On hold here, but it may be running on Facebook. Pause it again.';
      }
      return delivery?.status === 'running'
        ? 'Running.'
        : delivery?.status === 'rejected'
          ? 'Facebook rejected the ad.'
          : 'Switched on. Facebook reviews the ad first, usually within a day.';
    case 'paused':
      return PAUSED_TEXT[row.pausedReason ?? 'person'];
    case 'ended':
      return 'Ended.';
    case 'deleting':
      return 'Being deleted on Facebook.';
    case 'deleted':
      return 'Deleted on Facebook before it ran. The draft is open again.';
    case 'not_approved':
      return 'Not approved. The draft is open again.';
  }
}

const isOver = ({ endsAt }: MockCampaign) => endsAt !== null && endsAt <= new Date().toISOString();

function actionsOf(row: MockCampaign): Campaign['actions'] {
  const { status, activatedAt } = row;
  const free = !isChanging(row) && !row.pendingApproval;
  const over = isOver(row);
  const held = holdOf(row) !== null;
  const stopped = STOPPED.includes(status);
  const ranBefore = status === 'paused' || (held && status === 'active');
  const startPaused = status === 'scheduled' && row.startPaused === true;
  return {
    retry: stopped && !held,
    deleteCreated: activatedAt === null && (stopped || status === 'scheduled'),
    recheckPayment: status === 'needs_payment_method' && !held,
    // A pause overrides a resume or a new budget that is under way.
    pause:
      (status === 'active' && !(isChanging(row) && row.change?.kind === 'pause')) ||
      (status === 'paused' && isChanging(row) && row.change?.kind === 'resume'),
    // On hold it is the one way back, from wherever the campaign was stopped.
    resume: free && ((ranBefore && !over) || (held && (stopped || startPaused))),
    editBudget: (status === 'active' || status === 'paused') && free && !over,
  };
}

type Days = Parameters<typeof resultsOf>[1];

function toSummary(row: MockCampaign, days: Days): CampaignSummary {
  const { id, draftId, name, status, goal, adAccount, budget, budgetType } = row;
  const { startsAt, endsAt, delivery, createdAt, updatedAt } = row;
  return {
    ...{ id, draftId, name, status, goal, adAccount, budget, budgetType },
    ...{ startsAt, endsAt, delivery, createdAt, updatedAt },
    statusText: statusTextOf(row),
    inProgress: IN_PROGRESS.includes(status) || isChanging(row),
    results: resultsOf(row, days),
    pausedReason: status === 'paused' ? (row.pausedReason ?? 'person') : null,
    change: row.change ?? null,
    pendingApproval: row.pendingApproval ?? null,
    outsideChange: row.outsideChange ?? null,
    hold: holdOf(row),
  };
}

const text = (money: Money) => formatMoney(money, 'en-IN');

/** Per ad account of these campaigns. */
function warningsOf(db: MockDb, businessId: string, rows: readonly MockCampaign[]) {
  const accounts = new Map(rows.map(({ adAccount }) => [adAccount.externalId, adAccount]));
  const warnings: CampaignWarning[] = [];
  for (const { externalId, name, currency } of accounts.values()) {
    const adAccount = { externalId, name };
    const limit = getMockSpendLimit(db, businessId, externalId);
    const month = spentThisMonth(db, businessId, { externalId, currency }, limit);
    if (limit !== null && month !== null && month.percent !== null && month.percent >= 80) {
      const amounts = `${name} has spent ${text(month.spent)} of its ${text(limit)} monthly limit.`;
      warnings.push(
        month.percent >= 100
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
    const asset = getMockMetaAssets(businessId).assets.find((a) => a.externalId === externalId);
    if (asset?.kind === 'ad_account' && asset.spendCap === null) {
      warnings.push({
        code: 'no_account_spending_limit',
        adAccount,
        message: 'This ad account has no spending limit in Meta itself.',
        nextStep: 'Set an account spending limit in Meta as a backstop (Ads Manager → Billing).',
      });
    }
  }
  return warnings;
}

export function toMockCampaign(db: MockDb, row: MockCampaign, days: Days = {}): Campaign {
  const failedStep = STOPPED.includes(row.status) ? (row.problem?.step ?? null) : null;
  const approval = getMockApprovals(db).find(({ id }) => id === row.approvalId);
  // An ID of its own for each step that made something.
  const made = (step: number) => (row.done > step ? `1202100000000000${String(step)}` : null);
  const results = resultsOf(row, days);
  const delivery = row.delivery?.status ?? null;
  return {
    ...toSummary(row, days),
    adSets: [
      {
        ...{ id: row.id, name: `${row.name}: ad set`, metaId: made(2), delivery, results },
        ads: [{ id: row.draftId, name: `${row.name}: ad`, metaId: made(4), delivery, results }],
      },
    ],
    warnings: OVER.includes(row.status) ? [] : warningsOf(db, row.businessId, [row]),
    budgetLevel: row.budgetLevel,
    progress: CAMPAIGN_PUBLISH_STEPS.map((step, index) => ({
      step,
      status: index < row.done ? 'done' : step === failedStep ? 'failed' : 'waiting',
    })),
    problem: STOPPED.includes(row.status) ? row.problem : null,
    actions: actionsOf(row),
    meta: { campaignId: made(1), adSetId: made(2), creativeId: made(3), adId: made(4) },
    destinationUrl: row.destinationUrl,
    requestedBy: row.requestedBy,
    reason: row.reason,
    approval: approval === undefined ? null : { id: approval.id, status: approval.status },
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
    selfApproved: row.selfApproved,
    scheduledTaskId: row.scheduledTaskId,
    activatedAt: row.activatedAt,
  };
}

// ---- What happens in the background ----------------------------------------------------------------------

/** To the member who submitted it, as the API sends it. */
function tell(db: MockDb, row: MockCampaign, type: string, title: string, body: string): void {
  if (row.requestedBy.userId === null) return;
  getMockNotifications(db).push({
    id: uuidv7(),
    businessId: row.businessId,
    userId: row.requestedBy.userId,
    type,
    title: `${title}: ${row.name}`,
    body,
    link: `/b/${row.businessId}/ads/campaigns/${row.id}`,
    entity: { type: 'campaign', id: row.id },
    readAt: null,
    createdAt: new Date().toISOString(),
  });
}

function stop(
  db: MockDb,
  row: MockCampaign,
  status: CampaignStatus,
  problem: NonNullable<Campaign['problem']>,
): void {
  Object.assign(row, { status, problem, working: null });
  const body = `${problem.message} ${problem.nextStep}`;
  tell(db, row, 'campaign.needs_attention', 'Your campaign is not running yet', body);
}

function openDraftAgain(db: MockDb, row: MockCampaign): void {
  const draft = (db as MockDbWithCampaigns).campaignDrafts?.find(({ id }) => id === row.draftId);
  if (draft === undefined) return;
  Object.assign(draft, { status: 'draft', campaignId: null, version: draft.version + 1 });
}

function start(row: MockCampaign, status: 'publishing' | 'deleting'): void {
  const working = { since: Date.now(), from: row.done };
  Object.assign(row, { status, problem: null, working, updatedAt: new Date().toISOString() });
}

function lastChecks(db: MockDb, row: MockCampaign, now: string): void {
  const account = getMockMetaAssets(row.businessId).assets.find(
    ({ externalId }) => externalId === row.adAccount.externalId,
  );
  if (account?.kind === 'ad_account' && account.hasPaymentMethod === false) {
    stop(db, row, 'needs_payment_method', {
      step: 'activate',
      code: 'no_payment_method',
      message:
        'The ad account has no payment method on Facebook. The campaign is ready and paused.',
      nextStep: 'Add a payment method on Facebook, then check again.',
    });
  } else if (row.startsAt !== null && row.startsAt > now) {
    Object.assign(row, {
      ...{ status: 'scheduled', scheduledTaskId: uuidv7(), working: null },
      ...{ hold: null, startPaused: false },
    });
  } else {
    switchOn(db, row, now);
  }
}

function switchOn(db: MockDb, row: MockCampaign, now: string): void {
  Object.assign(row, {
    status: 'active',
    done: CAMPAIGN_PUBLISH_STEPS.length,
    working: null,
    scheduledTaskId: null,
    hold: null,
    activatedAt: now,
    delivery: { status: 'in_review', checkedAt: now },
  });
  const body = 'Facebook reviews the ad first, usually within a day. Then it starts.';
  tell(db, row, 'campaign.live', 'Your campaign is switched on', body);
}

function startChange(row: MockCampaign, kind: CampaignChangeKind, budget: Money | null = null) {
  Object.assign(row, {
    change: { kind, status: 'in_progress', budget, message: null, nextStep: null },
    changeSince: Date.now(),
    pendingApproval: null,
    pendingBudget: null,
    updatedAt: new Date().toISOString(),
  });
}

/** Today in the ad account's timezone, as YYYY-MM-DD. */
const accountDay = ({ adAccount }: MockCampaign) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: adAccount.timezone }).format(new Date());

const budgetAtDayStart = (row: MockCampaign): number =>
  row.budgetDayStart?.day === accountDay(row)
    ? row.budgetDayStart.amountMinor
    : row.budget.amountMinor;

/** The approval of a change was decided, or Facebook answered. */
function settleChange(db: MockDb, row: MockCampaign): boolean {
  if (row.pendingApproval) {
    const { id, change } = row.pendingApproval;
    const status = getMockApprovals(db).find((approval) => approval.id === id)?.status;
    if (status === undefined || status === 'pending') return false;
    if (status === 'approved') startChange(row, change, row.pendingBudget ?? null);
    else row.pendingApproval = null;
    return true;
  }
  const { change, changeSince = null } = row;
  if (change?.status !== 'in_progress' || changeSince === null) return false;
  if (Date.now() - changeSince < MOCK_STEP_MS) return false;
  row.change = null;
  if (change.kind === 'pause') Object.assign(row, { status: 'paused', pausedReason: 'person' });
  else if (change.kind === 'resume') {
    Object.assign(row, { status: 'active', pausedReason: null, hold: null });
  } else if (change.budget !== null) {
    row.budgetDayStart = { day: accountDay(row), amountMinor: budgetAtDayStart(row) };
    row.budget = change.budget;
  }
  return true;
}

/** Moves one campaign on to where it is by now; true when something changed. */
function settle(db: MockDb, row: MockCampaign): boolean {
  if (settleChange(db, row)) return true;
  const now = new Date().toISOString();
  if (row.status === 'waiting_for_approval') {
    const approval = getMockApprovals(db).find(({ id }) => id === row.approvalId);
    if (approval === undefined || approval.status === 'pending') return false;
    if (approval.status === 'approved') {
      Object.assign(row, { approvedBy: approval.decidedBy, approvedAt: approval.decidedAt });
      start(row, 'publishing');
    } else {
      row.status = 'not_approved';
      openDraftAgain(db, row);
    }
    return true;
  }
  const mayStart = row.status === 'scheduled' && row.startPaused !== true;
  if (mayStart && row.startsAt !== null && row.startsAt <= now) {
    switchOn(db, row, now);
    return true;
  }
  if (row.working === null) return false;
  const steps = Math.floor((Date.now() - row.working.since) / MOCK_STEP_MS);
  if (steps < 1) return false;
  if (row.status === 'deleting') {
    Object.assign(row, { status: 'deleted', done: 0, working: null, scheduledTaskId: null });
    openDraftAgain(db, row);
    return true;
  }
  if (!isPublishingOn(db)) {
    stop(db, row, 'publishing_off', {
      step: CAMPAIGN_PUBLISH_STEPS[row.done] ?? 'activate',
      code: 'publishing_switched_off',
      message: 'Publishing is switched off for this workspace.',
      nextStep: 'Contact support to have it switched on, then retry.',
    });
    return true;
  }
  const done = Math.min(row.working.from + steps, LAST_CHECKS + 1);
  if (done > LAST_CHECKS) {
    row.done = LAST_CHECKS;
    lastChecks(db, row, now);
    return true;
  }
  const changed = done !== row.done;
  row.done = done;
  return changed;
}

/** What the worker did since the last look. */
export function settleCampaigns(db: MockDb, businessId: string): void {
  const changed = getMockCampaigns(db)
    .filter((row) => row.businessId === businessId)
    .filter((row) => settle(db, row));
  if (changed.length === 0) return;
  for (const row of changed) row.updatedAt = new Date().toISOString();
  saveMockDb();
}

// ---- Submitting --------------------------------------------------------------------------------------------

function assertWithinLimit(budget: Money, daily: boolean, externalId: string, limit: Money | null) {
  const refuse = (
    message: string,
    details: Omit<AdSpendConflictDetails, 'adAccountExternalId'>,
  ): MockApiError =>
    new MockApiError(409, 'CONFLICT', message, { ...details, adAccountExternalId: externalId });
  if (limit === null) {
    throw refuse(
      'Set a monthly spend limit for this ad account first. An Owner or Admin can do this.',
      { reason: 'monthly_spend_limit_not_set', month: null, limit, planned: null, over: null },
    );
  }
  // Close enough for a mock, as in campaign-rules.ts.
  const { currency } = budget;
  const planned = { amountMinor: budget.amountMinor * (daily ? 31 : 1), currency };
  const over = { amountMinor: planned.amountMinor - limit.amountMinor, currency };
  if (over.amountMinor <= 0) return;
  const month = new Date().toISOString().slice(0, 7);
  throw refuse(
    `This would exceed your ${text(limit)} monthly limit by ${text(over)}: up to ${text(planned)} planned.`,
    { reason: 'monthly_spend_limit_exceeded', month, limit, planned, over },
  );
}

/** The draft's campaign: the one it has already, or a new one after the same checks as the API's. */
export function submitMockDraft(
  db: MockDb,
  auth: Auth,
  business: MockBusiness,
  row: MockCampaignDraft,
  { draft, limit, reason }: { draft: CampaignDraft; limit: Money | null; reason: string | null },
): MockCampaign {
  const existing = getMockCampaigns(db).find(({ id }) => id === row.campaignId);
  if (existing !== undefined) return existing;
  const { campaign, adSet, leadCollection } = draft.steps;
  const { name, goal, budgetType, budgetLevel } = campaign.data;
  const { budget, startsAtUtc, endsAtUtc } = adSet.data;
  if (budget !== null) {
    assertWithinLimit(budget, budgetType !== 'lifetime', draft.adAccount.externalId, limit);
  }
  const failing = (draft.checklist?.items ?? []).filter(
    ({ key, status }) => status === 'fail' && key !== 'payment_method',
  );
  if (failing.length > 0 || name === null || goal === null || budget === null) {
    throw new MockApiError(
      409,
      'CONFLICT',
      `This campaign is not ready to publish: ${failing[0]?.reason ?? 'Something is missing.'}`,
      { reason: 'checklist_not_ready', items: failing },
    );
  }

  const id = uuidv7();
  const now = new Date().toISOString();
  const role = db.memberships.find(
    (member) => member.businessId === business.id && member.userId === auth.userId,
  )?.role;
  const selfApproved = role === 'owner' || role === 'admin';
  const requestedBy = actorFor(db, auth.userId);
  const data = leadCollection?.data;
  const landingPage = data?.method === 'landing_page' ? data.landingPageUrl : null;
  let destinationUrl: string | null = null;
  if (landingPage !== null) {
    const url = new URL(landingPage);
    const tags = { source: 'facebook', medium: 'paid', campaign: id, content: uuidv7() };
    for (const [tag, value] of Object.entries(tags)) {
      if (!url.searchParams.has(`utm_${tag}`)) url.searchParams.set(`utm_${tag}`, value);
    }
    destinationUrl = url.href;
  }
  const submitted: MockCampaign = {
    id,
    businessId: business.id,
    draftId: row.id,
    name,
    status: selfApproved ? 'publishing' : 'waiting_for_approval',
    goal,
    adAccount: {
      externalId: draft.adAccount.externalId,
      name: draft.adAccount.name,
      currency: draft.adAccount.currency,
      timezone: draft.adAccount.timezone,
    },
    budget,
    budgetType: budgetType ?? 'daily',
    budgetLevel,
    startsAt: startsAtUtc,
    endsAt: endsAtUtc,
    delivery: null,
    problem: null,
    destinationUrl,
    requestedBy,
    reason,
    approvalId: null,
    approvedBy: selfApproved ? { userId: auth.userId, name: requestedBy.name } : null,
    approvedAt: selfApproved ? now : null,
    selfApproved,
    scheduledTaskId: null,
    activatedAt: null,
    done: 0,
    working: selfApproved ? { since: Date.now(), from: 0 } : null,
    createdAt: now,
    updatedAt: now,
  };
  if (!selfApproved) {
    const money = `${text(budget)} ${budgetType === 'daily' ? 'a day' : 'in total'}`;
    submitted.approvalId = uuidv7();
    getMockApprovals(db).push({
      id: submitted.approvalId,
      businessId: business.id,
      actionType: 'meta.campaign.publish',
      status: 'pending',
      title: `Publish campaign: ${name}`,
      summary: `Publish this campaign on Facebook and spend ${money}.`,
      details: [
        { label: 'Ad account', value: draft.adAccount.name },
        { label: 'Budget', value: money },
      ],
      requestedBy,
      reason,
      createdAt: now,
      expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      jobId: null,
    });
  }
  getMockCampaigns(db).push(submitted);
  Object.assign(row, { status: 'submitted', campaignId: id });
  saveMockDb();
  return submitted;
}

// ---- Handlers --------------------------------------------------------------------------------------------

type CampaignParams = { businessId: string; campaignId: string };

type Run = (row: MockCampaign, db: MockDb, who: { auth: Auth; decides: boolean }) => number;

function withCampaign(
  access: 'read' | 'write',
  run: (request: Request) => Run | Promise<Run>,
): (call: { request: Request; params: CampaignParams }) => Promise<Response> {
  return ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      if (access === 'write') requirePermission(role, 'drafts.write');
      const days =
        access === 'write'
          ? {}
          : parseInput(
              getCampaignQuerySchema,
              Object.fromEntries(new URL(request.url).searchParams),
            );
      const act = await run(request);
      settleCampaigns(db, business.id);
      const row = getMockCampaigns(db).find(
        ({ id, businessId }) => id === params.campaignId && businessId === business.id,
      );
      if (row === undefined) throw notFound();
      return idempotent(request, auth, db, () => {
        const status = act(row, db, { auth, decides: role === 'owner' || role === 'admin' });
        if (access === 'write') saveMockDb();
        return ok(campaignSchema, toMockCampaign(db, row, days), status);
      });
    });
}
const stateConflict = (row: MockCampaign, message: string) =>
  new MockApiError(409, 'CONFLICT', message, { reason: 'campaign_state', status: row.status });

/** Resume and budget wait for each other; a pause does not wait. */
function assertFree(row: MockCampaign): void {
  if (isChanging(row)) {
    const message = 'Another change of this campaign is under way. Wait a moment.';
    throw new MockApiError(409, 'CONFLICT', message, { reason: 'change_in_progress' });
  }
  if (row.pendingApproval) {
    const message =
      'Another change of this campaign waits for approval. Decide on it, or cancel it, first.';
    throw new MockApiError(409, 'CONFLICT', message, { reason: 'change_pending' });
  }
}

const pause: Run = (row) => {
  if (actionsOf(row).pause === true) startChange(row, 'pause');
  else if (row.status !== 'paused' && !isChanging(row)) {
    throw stateConflict(row, 'This campaign is not running.');
  }
  return 202;
};

const assertBudgetFits = (db: MockDb, row: MockCampaign, budget: Money) => {
  const { externalId } = row.adAccount;
  const limit = getMockSpendLimit(db, row.businessId, externalId);
  assertWithinLimit(budget, row.budgetType === 'daily', externalId, limit);
};

/** Who may lift a hold, and when: at the monthly limit only once the ad account is below it again. */
function assertMayLift(db: MockDb, row: MockCampaign, hold: CampaignHold, decides: boolean): void {
  if (!decides) throw onHoldConflict(hold);
  if (hold.kind !== 'monthly_limit') return;
  const { externalId, currency } = row.adAccount;
  const limit = getMockSpendLimit(db, row.businessId, externalId);
  const month = spentThisMonth(db, row.businessId, { externalId, currency }, limit);
  if ((month?.percent ?? 0) >= 100) throw onHoldConflict(hold);
}

const resume: Run = (row, db, { decides }) => {
  const hold = holdOf(row);
  if (row.status === 'active' && hold === null) return 202;
  if (isChanging(row) && row.change?.kind === 'resume') return 202;
  if (hold !== null) {
    assertMayLift(db, row, hold, decides);
    if (row.status === 'publishing' || row.status === 'waiting_for_images') return 202;
  }
  assertFree(row);
  if (actionsOf(row).resume !== true) {
    throw stateConflict(row, 'Only a paused campaign that has not ended can be resumed.');
  }
  assertBudgetFits(db, row, row.budget);
  // One that never ran goes on where it was stopped. The hold goes when that worked, not now.
  if (row.status === 'paused' || row.status === 'active') startChange(row, 'resume');
  else start(row, 'publishing');
  return 202;
};

/**
 * The API's defaults of `limits` (GET …/autonomy). Mock-only: the mock has no autonomy settings, so a business
 * cannot change them here.
 */
const BUDGET_CHANGE_PERCENT_PER_DAY = 20;
const BUDGET_CHANGE_PER_DAY: Money = { amountMinor: 200_000, currency: 'INR' };

/**
 * Whether a new budget waits for approval (D39; packages/gateway/src/ad-guardrails.ts). `decider`: an Owner or
 * Admin. No mock route is called by the AI: its rule stands here so that a mock of the AI's work can use it. On
 * Assist and Manual all its changes wait, cuts too, and so they do within Autopilot's default limits.
 */
export function mockBudgetNeedsApproval({
  by,
  now,
  dayStartMinor,
  next,
}: {
  by: 'decider' | 'editor' | 'ai';
  now: Money;
  dayStartMinor: number;
  next: Money;
}): boolean {
  if (by === 'ai') return true;
  if (by === 'decider' || next.amountMinor <= now.amountMinor) return false;
  const raise = next.amountMinor - dayStartMinor;
  if (raise * 100 > BUDGET_CHANGE_PERCENT_PER_DAY * dayStartMinor) return true;
  // Nothing is converted: in another currency only the percentage counts.
  return (
    next.currency === BUDGET_CHANGE_PER_DAY.currency && raise > BUDGET_CHANGE_PER_DAY.amountMinor
  );
}

const setBudget =
  (budget: Money): Run =>
  (row, db, { auth, decides }) => {
    assertFree(row);
    if (actionsOf(row).editBudget !== true) {
      throw stateConflict(row, 'Only the budget of a running or paused campaign can be changed.');
    }
    // Spending less is never refused by the monthly limit.
    if (budget.amountMinor > row.budget.amountMinor) assertBudgetFits(db, row, budget);
    const waits = mockBudgetNeedsApproval({
      by: decides ? 'decider' : 'editor',
      now: row.budget,
      dayStartMinor: budgetAtDayStart(row),
      next: budget,
    });
    if (!waits) {
      startChange(row, 'budget', budget);
      return 202;
    }
    const id = uuidv7();
    getMockApprovals(db).push({
      id,
      businessId: row.businessId,
      actionType: 'meta.campaign.budget',
      status: 'pending',
      title: `Change budget: ${row.name}`,
      summary: `Change the budget of this campaign from ${text(row.budget)} to ${text(budget)}.`,
      details: [
        { label: 'Campaign', value: row.name },
        { label: 'Ad account', value: row.adAccount.name },
      ],
      requestedBy: actorFor(db, auth.userId),
      reason: null,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      jobId: null,
    });
    Object.assign(row, { pendingApproval: { id, change: 'budget' }, pendingBudget: budget });
    return 202;
  };

/** What "Pause all" does with one campaign; false when it was not running. */
function brake(db: MockDb, row: MockCampaign, by: CampaignHold['by']): boolean {
  if (actionsOf(row).pause === true) startChange(row, 'pause');
  else if (row.status === 'scheduled' && row.startPaused !== true) {
    Object.assign(row, { startPaused: true, updatedAt: new Date().toISOString() });
  } else if (row.status === 'publishing' || row.status === 'waiting_for_images') {
    stop(db, row, 'blocked', {
      step: CAMPAIGN_PUBLISH_STEPS[row.done] ?? 'activate',
      code: 'stopped_by_pause',
      message: 'It was stopped by "Pause all campaigns" before it was switched on.',
      nextStep: 'An Owner or Admin can resume it when it may run. Or delete what was created.',
    });
  } else return false;
  row.hold ??= mockHold('pause_all', by);
  return true;
}

type TaskParams = { businessId: string; taskId: string };

function withStart(write: boolean) {
  return ({ request, params }: { request: Request; params: TaskParams }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      if (write) requirePermission(role, 'drafts.write');
      const row = getMockCampaigns(db).find(
        ({ scheduledTaskId, businessId }) =>
          scheduledTaskId === params.taskId && businessId === business.id,
      );
      if (!row?.startsAt) throw notFound();
      const { startsAt } = row;
      return idempotent(request, auth, db, () => {
        if (write) {
          assertNotOnHold(row);
          Object.assign(row, { startPaused: false, updatedAt: new Date().toISOString() });
          saveMockDb();
        }
        const task: ScheduledTask = {
          id: params.taskId,
          module: 'meta_ads',
          kind: 'meta.campaign-start',
          title: `Start campaign: ${row.name}`,
          status: row.startPaused === true ? 'paused' : 'scheduled',
          runAt: startsAt,
          repeat: null,
          timezone: row.adAccount.timezone,
          nextRunAt: startsAt,
          lastRunAt: null,
          lastResult: null,
          failureReason: null,
          createdBy: row.requestedBy,
          approval: null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          system: false,
          pendingChange: null,
        };
        return ok(scheduledTaskSchema, task);
      });
    });
}

export const campaignPublishingHandlers = [
  http.get<{ businessId: string }>(CAMPAIGNS, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { business } = requireBusiness(db, authenticate(request, db), params.businessId);
      const query = parseInput(
        listCampaignsQuerySchema,
        Object.fromEntries(new URL(request.url).searchParams),
      );
      settleCampaigns(db, business.id);
      const rows = getMockCampaigns(db)
        .filter(
          ({ businessId, status }) =>
            businessId === business.id && (query.status ?? status) === status,
        )
        .reverse();
      const { page, nextCursor } = pageOf(rows, query.cursor, query.limit);
      return ok(campaignListSchema, {
        data: page.map((row) => toSummary(row, query)),
        nextCursor,
        warnings: warningsOf(
          db,
          business.id,
          getMockCampaigns(db).filter(
            (row) => row.businessId === business.id && !OVER.includes(row.status),
          ),
        ),
      });
    }),
  ),

  http.get<CampaignParams>(
    `${CAMPAIGNS}/:campaignId`,
    withCampaign('read', () => () => 200),
  ),

  http.post<{ businessId: string }>(`${CAMPAIGNS}/pause-all`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      requirePermission(role, 'approvals.decide');
      const { adAccountExternalId } = parseInput(
        pauseAllCampaignsRequestSchema,
        await readBody(request),
      );
      settleCampaigns(db, business.id);
      return idempotent(request, auth, db, () => {
        const campaignIds = getMockCampaigns(db)
          .filter(
            ({ businessId, adAccount }) =>
              businessId === business.id &&
              (adAccountExternalId ?? adAccount.externalId) === adAccount.externalId,
          )
          .filter((row) => brake(db, row, actorFor(db, auth.userId)))
          .map(({ id }) => id);
        saveMockDb();
        return ok(pauseAllCampaignsResponseSchema, { campaignIds }, 202);
      });
    }),
  ),

  http.post<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/pause`,
    withCampaign('write', () => pause),
  ),

  http.post<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/resume`,
    withCampaign('write', () => resume),
  ),

  http.put<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/budget`,
    withCampaign('write', async (request) =>
      setBudget(parseInput(updateCampaignBudgetRequestSchema, await readBody(request)).budget),
    ),
  ),

  http.get<TaskParams>(TASK, withStart(false)),
  http.post<TaskParams>(`${TASK}/resume`, withStart(true)),

  http.post<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/retry`,
    withCampaign('write', () => (row) => {
      assertNotOnHold(row);
      if (actionsOf(row).retry) start(row, 'publishing');
      else if (row.status !== 'publishing' && row.status !== 'waiting_for_images') {
        throw stateConflict(row, 'There is nothing to try again for this campaign now.');
      }
      return 202;
    }),
  ),

  http.post<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/delete-created`,
    withCampaign('write', () => (row) => {
      if (actionsOf(row).deleteCreated) start(row, 'deleting');
      else if (row.status !== 'deleting' && row.status !== 'deleted') {
        throw stateConflict(row, 'This campaign cannot be deleted here now.');
      }
      return 202;
    }),
  ),

  http.post<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/recheck-payment`,
    withCampaign('write', () => (row) => {
      assertNotOnHold(row);
      if (row.status === 'publishing') return 200;
      if (row.status !== 'needs_payment_method') {
        throw stateConflict(row, 'This campaign does not wait for a payment method.');
      }
      const account = getMockMetaAssets(row.businessId).assets.find(
        ({ externalId }) => externalId === row.adAccount.externalId,
      );
      if (account?.kind === 'ad_account' && account.hasPaymentMethod !== false) {
        start(row, 'publishing');
      }
      return 200;
    }),
  ),
];
