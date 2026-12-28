/**
 * MSW handlers for submitted campaigns (contracts shared/campaigns.ts; D29), part of the `campaigns`
 * group. Texts and rules follow packages/gateway/src/meta/campaigns.ts and campaign-problems.ts.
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
  listCampaignsQuerySchema,
  type AdSpendConflictDetails,
  type Campaign,
  type CampaignDraft,
  type CampaignStatus,
  type CampaignSummary,
  type Money,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import type { ShownCampaignStatus } from '@/components/ads/campaign-status-model';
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
import type { MockCampaignDraft } from './campaigns';
import { getMockMetaAssets } from './connections';
import { pageOf } from './contacts-state';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness, type MockDb } from './db';
import { getMockNotifications } from './notifications';
import { MockApiError, handle, notFound, ok, parseInput } from './respond';

const CAMPAIGNS = `${API_BASE_URL}/api/v1/businesses/:businessId/campaigns`;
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

function statusTextOf({
  status,
  done,
  delivery,
}: Pick<MockCampaign, 'done' | 'delivery'> & { status: ShownCampaignStatus }): string {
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
      return 'Ready. It starts by itself on its start date.';
    case 'active':
      return delivery?.status === 'running'
        ? 'Running.'
        : delivery?.status === 'rejected'
          ? 'Facebook rejected the ad.'
          : 'Switched on. Facebook reviews the ad first, usually within a day.';
    case 'paused':
      return 'Paused.';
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

const actionsOf = ({ status, activatedAt }: MockCampaign): Campaign['actions'] => ({
  retry: STOPPED.includes(status),
  deleteCreated: activatedAt === null && (STOPPED.includes(status) || status === 'scheduled'),
  recheckPayment: status === 'needs_payment_method',
});

function toSummary(row: MockCampaign): CampaignSummary {
  const { id, draftId, name, status, goal, adAccount, budget, budgetType } = row;
  const { startsAt, endsAt, delivery, createdAt, updatedAt } = row;
  return {
    ...{ id, draftId, name, status, goal, adAccount, budget, budgetType },
    ...{ startsAt, endsAt, delivery, createdAt, updatedAt },
    statusText: statusTextOf(row),
    inProgress: IN_PROGRESS.includes(status),
  };
}

export function toMockCampaign(db: MockDb, row: MockCampaign): Campaign {
  const failedStep = STOPPED.includes(row.status) ? (row.problem?.step ?? null) : null;
  const approval = getMockApprovals(db).find(({ id }) => id === row.approvalId);
  // An ID of its own for each step that made something.
  const made = (step: number) => (row.done > step ? `1202100000000000${String(step)}` : null);
  return {
    ...toSummary(row),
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
  if (draft !== undefined) Object.assign(draft, { status: 'draft', campaignId: null });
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
    Object.assign(row, { status: 'scheduled', scheduledTaskId: uuidv7(), working: null });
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
    activatedAt: now,
    delivery: { status: 'in_review', checkedAt: now },
  });
  const body = 'Facebook reviews the ad first, usually within a day. Then it starts.';
  tell(db, row, 'campaign.live', 'Your campaign is switched on', body);
}

/** Moves one campaign on to where it is by now; true when something changed. */
function settle(db: MockDb, row: MockCampaign): boolean {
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
  if (row.status === 'scheduled' && row.startsAt !== null && row.startsAt <= now) {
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

const text = (money: Money) => formatMoney(money, 'en-IN');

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

function withCampaign(access: 'read' | 'write', run: (row: MockCampaign, db: MockDb) => number) {
  return ({ request, params }: { request: Request; params: CampaignParams }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      if (access === 'write') requirePermission(role, 'drafts.write');
      settleCampaigns(db, business.id);
      const row = getMockCampaigns(db).find(
        ({ id, businessId }) => id === params.campaignId && businessId === business.id,
      );
      if (row === undefined) throw notFound();
      return idempotent(request, auth, db, () => {
        const status = run(row, db);
        if (access === 'write') saveMockDb();
        return ok(campaignSchema, toMockCampaign(db, row), status);
      });
    });
}
const stateConflict = (row: MockCampaign, message: string) =>
  new MockApiError(409, 'CONFLICT', message, { reason: 'campaign_state', status: row.status });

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
      return ok(campaignListSchema, { data: page.map(toSummary), nextCursor });
    }),
  ),

  http.get<CampaignParams>(
    `${CAMPAIGNS}/:campaignId`,
    withCampaign('read', () => 200),
  ),

  http.post<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/retry`,
    withCampaign('write', (row) => {
      if (actionsOf(row).retry) start(row, 'publishing');
      else if (row.status !== 'publishing' && row.status !== 'waiting_for_images') {
        throw stateConflict(row, 'There is nothing to try again for this campaign now.');
      }
      return 202;
    }),
  ),

  http.post<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/delete-created`,
    withCampaign('write', (row) => {
      if (actionsOf(row).deleteCreated) start(row, 'deleting');
      else if (row.status !== 'deleting' && row.status !== 'deleted') {
        throw stateConflict(row, 'This campaign cannot be deleted here now.');
      }
      return 202;
    }),
  ),

  http.post<CampaignParams>(
    `${CAMPAIGNS}/:campaignId/recheck-payment`,
    withCampaign('write', (row) => {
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
