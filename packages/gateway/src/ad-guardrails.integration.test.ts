/**
 * The ad spend guardrails in the gateway, against the real PostgreSQL (Week 3 plan day 18; V1 plan 9.7;
 * D27). Two stand-in actions take the place of day 19's publish and day 20's budget edit. Nothing here
 * goes through the wizard: `gateway.execute` is what POST …/actions, the AI and other modules call, so
 * these are the rules for a call that skips it.
 */
import { adSpendConflictDetailsSchema } from '@marketing-os/contracts';
import { AppError, getContext } from '@marketing-os/core';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createActionRegistry, defineAction } from './actions.js';
import { createApprovals } from './approvals.js';
import { createGateway } from './gateway.js';
import { testBroadcastJob } from './jobs/test-broadcast.js';
import { setAdSpendLimit } from './meta/spend-limits.js';
import {
  AD_ASSIST_APPROVAL_SETTING,
  AD_BUDGET_CHANGE_SETTING,
  APPROVAL_LIMITS_SETTING,
  AUTOPILOT_LIMITS_SETTING,
  monthlySpendLimitSetting,
} from './settings.js';
import {
  activityOf,
  asAi,
  asPerson,
  asSystemTest,
  createTestBusiness,
  testDatabase,
  type Person,
  type TestBusiness,
} from './test/support.js';

const database = testDatabase();
afterAll(() => database.close());
const NOW = new Date('2027-01-10T06:00:00.000Z');
const ACCOUNT = '1001001001';
const TIMEZONE = 'Asia/Kolkata';
const inr = (rupees: number) => ({ amountMinor: rupees * 100, currency: 'INR' });

const base = {
  permission: 'drafts.write' as const,
  job: testBroadcastJob,
  toJobPayload: (_input: never, payload: object) => ({ ...payload, recipients: 1 }) as never,
  describe: () => ({ title: 'Ads', summary: 'A stand-in for an ad action', details: [] }),
};
const planned = (amountMinor: number) => ({
  type: 'daily' as const,
  amountMinor,
  start: NOW,
  end: null,
  timezone: TIMEZONE,
});

/** Day 19: publish the draft, which counts as submitted from then on. */
const publish = defineAction({
  ...base,
  type: 'meta.test_publish',
  needsApproval: true,
  input: z.strictObject({ draftId: z.uuid(), rupeesADay: z.int(), account: z.string().optional() }),
  adAction: (input) =>
    Promise.resolve({
      adAccountExternalId: input.account ?? ACCOUNT,
      currency: 'INR',
      campaignDraftId: input.draftId,
      budget: planned(input.rupeesADay * 100),
    }),
  inTransaction: async (tx, input) => {
    await tx.campaignDraft.updateMany({
      where: { id: input.draftId },
      data: { status: 'submitted' },
    });
  },
});
/** Day 20: change a live budget. */
const changeBudget = defineAction({
  ...base,
  type: 'meta.test_budget',
  needsApproval: false,
  input: z.strictObject({ from: z.int(), to: z.int(), dayStart: z.int().optional() }),
  adAction: ({ from, to, dayStart }) =>
    Promise.resolve({
      adAccountExternalId: ACCOUNT,
      currency: 'INR',
      campaignDraftId: null,
      budget: planned(to * 100),
      budgetChange: { currentMinor: from * 100, dayStartMinor: (dayStart ?? from) * 100 },
    }),
  limits: (input) => ({ spend: inr(input.to), changesLive: true }),
});
/** A pause spends nothing. */
const pause = defineAction({
  ...base,
  type: 'meta.test_pause',
  needsApproval: false,
  input: z.strictObject({}),
  adAction: () =>
    Promise.resolve({
      adAccountExternalId: ACCOUNT,
      currency: 'INR',
      campaignDraftId: null,
      budget: null,
    }),
});
const actions = createActionRegistry([publish, changeBudget, pause]);
const now = () => NOW;
const gateway = createGateway({ platform: database.platform, actions, now });
const approvals = createApprovals({ database, platform: database.platform, actions, now });

interface Team extends TestBusiness {
  admin: Person;
  editor: Person;
}
let count = 0;
async function team(limitRupees?: number): Promise<Team> {
  count += 1;
  const business = await createTestBusiness(database, `ads-${String(count)}`);
  const t = {
    ...business,
    admin: await business.member('admin'),
    editor: await business.member('editor'),
  };
  if (limitRupees !== undefined) {
    await setting(t, monthlySpendLimitSetting(ACCOUNT), inr(limitRupees));
  }
  return t;
}
const system = <T>(t: Team, fn: () => Promise<T>) => asSystemTest(database, t.businessId, fn);
const as = <T>(t: Team, person: Person, fn: () => Promise<T>) =>
  asPerson(database, t.businessId, person, fn);

const setting = (t: Team, key: string, value: unknown) =>
  system(t, () =>
    getContext().db.businessSetting.upsert({
      where: { businessId_key: { businessId: t.businessId, key } },
      create: { businessId: t.businessId, key, value: value as object },
      update: { value: value as object },
    }),
  );
const autonomy = (t: Team, level: 'manual' | 'assist' | 'autopilot') =>
  system(t, () => getContext().db.business.updateMany({ data: { autonomyLevel: level } }));

/** A campaign draft with a daily budget from 1 January, submitted or not. */
async function draft(
  t: Team,
  rupeesADay: number,
  options: { submitted?: boolean; account?: string; endsAt?: string } = {},
): Promise<string> {
  const savedAt = NOW.toISOString();
  const row = await system(t, () =>
    getContext().db.campaignDraft.create({
      data: {
        businessId: t.businessId,
        adAccountExternalId: options.account ?? ACCOUNT,
        adAccountName: 'Ads',
        adAccountCurrency: 'INR',
        adAccountTimezone: TIMEZONE,
        schemaVersion: 1,
        status: options.submitted === true ? 'submitted' : 'draft',
        createdByType: 'system',
        steps: {
          campaign: {
            savedAt,
            data: {
              name: 'A',
              goal: 'leads',
              specialAdCategories: ['none'],
              budgetType: 'daily',
              budgetLevel: 'campaign',
            },
          },
          ad_set: {
            savedAt,
            data: {
              locations: [],
              ageMin: 18,
              ageMax: 65,
              gender: 'all',
              interests: [],
              savedAudience: null,
              placements: { mode: 'automatic' },
              budget: inr(rupeesADay),
              startsAt: '2027-01-01T09:00',
              endsAt: options.endsAt ?? null,
            },
          },
        },
      },
    }),
  );
  return row.id;
}

async function refused(work: Promise<unknown>) {
  const error = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error('expected a refusal', { cause: error });
  expect([error.status, error.code]).toEqual([409, 'CONFLICT']);
  return { message: error.message, details: adSpendConflictDetailsSchema.parse(error.details) };
}
const launch = (draftId: string, rupeesADay: number, account?: string) =>
  gateway.execute({
    type: 'meta.test_publish',
    input: { draftId, rupeesADay, ...(account === undefined ? {} : { account }) },
    reason: 'because',
  });
const budgetEdit = (from: number, to: number, dayStart?: number) =>
  gateway.execute({
    type: 'meta.test_budget',
    input: { from, to, ...(dayStart === undefined ? {} : { dayStart }) },
    reason: 'because',
  });

describe('the monthly limit', () => {
  it('no limit set: nothing can be published, not even by the Owner', async () => {
    const t = await team();
    const id = await draft(t, 10);
    const { message, details } = await refused(as(t, t.owner, () => launch(id, 10)));
    expect(details).toMatchObject({ reason: 'monthly_spend_limit_not_set', limit: null });
    expect(message).toContain('Set a monthly spend limit');
    const log = await activityOf(database, t.businessId);
    expect(log.at(-1)).toMatchObject({
      action: 'action.refused',
      metadata: { actionType: 'meta.test_publish', refusal: 'spend_guardrail' },
    });
  });

  it('under the limit passes; over it is refused with the amounts, for every actor', async () => {
    const t = await team(31_000);
    const id = await draft(t, 1000);
    const { message, details } = await refused(as(t, t.editor, () => launch(id, 1100)));
    expect(message).toMatch(/^This would exceed your ₹31,000 monthly limit by ₹3,100: /);
    expect(details).toEqual({
      reason: 'monthly_spend_limit_exceeded',
      adAccountExternalId: ACCOUNT,
      month: '2027-03',
      limit: inr(31_000),
      planned: inr(34_100),
      over: inr(3100),
    });
    await autonomy(t, 'autopilot');
    await refused(asAi(database, t.businessId, t.admin, () => launch(id, 1100)));
    // Refused means refused: no approval is waiting.
    expect(await system(t, () => getContext().db.approval.count())).toBe(0);
    expect(await as(t, t.owner, () => launch(id, 1000))).toMatchObject({ outcome: 'queued' });
  });

  it('adds up the submitted campaigns of the same ad account only', async () => {
    const t = await team(31_000);
    await draft(t, 600, { submitted: true });
    // Not counted: a draft nobody submitted, another ad account, and one that ended.
    await draft(t, 900);
    await draft(t, 900, { submitted: true, account: '2002002002' });
    await setting(t, monthlySpendLimitSetting('2002002002'), inr(100_000));
    const id = await draft(t, 401);
    const { details } = await refused(as(t, t.owner, () => launch(id, 401)));
    expect(details).toMatchObject({ planned: inr(31_031), over: inr(31) });
    expect(await as(t, t.owner, () => launch(id, 400))).toMatchObject({ outcome: 'queued' });
    // The other ad account has its own limit.
    const other = await draft(t, 2000, { account: '2002002002' });
    expect(await as(t, t.owner, () => launch(other, 2000, '2002002002'))).toMatchObject({
      outcome: 'queued',
    });
  });

  it('is checked again on approve', async () => {
    const t = await team(31_000);
    const id = await draft(t, 1000);
    const asked = await as(t, t.editor, () => launch(id, 1000));
    if (asked.outcome !== 'pending_approval') throw new Error('expected an approval');
    await setting(t, monthlySpendLimitSetting(ACCOUNT), inr(30_000));
    const error = await as(t, t.admin, () => approvals.approve(asked.approvalId)).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ details: { reason: 'action_no_longer_allowed' } });
    expect((error as Error).message).toContain('₹30,000 monthly limit by ₹1,000');
    await setting(t, monthlySpendLimitSetting(ACCOUNT), inr(31_000));
    expect(await as(t, t.admin, () => approvals.approve(asked.approvalId))).toMatchObject({
      status: 'approved',
    });
  });

  it('two campaigns published at the same moment cannot both take the last of the money', async () => {
    const t = await team(31_000);
    const [one, two] = [await draft(t, 600), await draft(t, 600)];
    const results = await Promise.allSettled(
      [one, two].map((id) => as(t, t.owner, () => launch(id, 600))),
    );
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = results.find((r) => r.status === 'rejected');
    expect(lost?.reason).toMatchObject({ details: { reason: 'monthly_spend_limit_exceeded' } });
    const log = (await activityOf(database, t.businessId)).map((e) => e.action);
    expect(log.filter((a) => a === 'action.queued')).toHaveLength(1);
    expect(log.filter((a) => a === 'action.refused')).toHaveLength(1);
  });

  it('a limit that cannot be read, or is in another currency, counts as none', async () => {
    const t = await team();
    const id = await draft(t, 10);
    for (const value of [{ amountMinor: 0, currency: 'INR' }, { amountMinor: 1e9 }, 'lots']) {
      await setting(t, monthlySpendLimitSetting(ACCOUNT), value);
      await refused(as(t, t.owner, () => launch(id, 10)));
    }
    await setting(t, monthlySpendLimitSetting(ACCOUNT), { amountMinor: 1e9, currency: 'USD' });
    const { details } = await refused(as(t, t.owner, () => launch(id, 10)));
    expect(details.reason).toBe('monthly_spend_limit_not_set');
  });

  it('only a person sets it, never the AI or a job', async () => {
    const t = await team();
    const asset = await system(t, async () => {
      const { db } = getContext();
      const account = await db.connectedAccount.create({
        data: { businessId: t.businessId, provider: 'meta', status: 'active' },
      });
      return db.connectedAsset.create({
        data: {
          businessId: t.businessId,
          connectedAccountId: account.id,
          kind: 'ad_account',
          externalId: ACCOUNT,
          name: 'Ads',
          currency: 'INR',
          checkedAt: NOW,
        },
      });
    });
    const set = () => setAdSpendLimit(asset.id, { limit: inr(500) }, NOW);
    await expect(asAi(database, t.businessId, t.owner, set)).rejects.toMatchObject({ status: 403 });
    await expect(system(t, set)).rejects.toMatchObject({ status: 403 });
    expect(await as(t, t.owner, set)).toMatchObject({ limit: inr(500), setAt: NOW.toISOString() });
  });
});

describe('a change to a live budget', () => {
  it('a raise needs no approval only within both 20 % and ₹2,000 a day', async () => {
    const t = await team(10_000_000);
    const by = (from: number, to: number, dayStart?: number) =>
      as(t, t.editor, () => budgetEdit(from, to, dayStart));
    // Exactly 20 % and exactly ₹2,000.
    expect(await by(10_000, 12_000)).toMatchObject({ outcome: 'queued', selfApproved: false });
    expect(await by(100, 120)).toMatchObject({ outcome: 'queued' });
    // Past the percentage only, past the amount only, past both.
    expect(await by(100, 121)).toMatchObject({ outcome: 'pending_approval' });
    expect(await by(50_000, 52_001)).toMatchObject({ outcome: 'pending_approval' });
    expect(await by(10_000, 12_001)).toMatchObject({ outcome: 'pending_approval' });
    // Two raises on one day add up.
    expect(await by(110, 120, 100)).toMatchObject({ outcome: 'queued' });
    expect(await by(110, 121, 100)).toMatchObject({ outcome: 'pending_approval' });
    expect(await by(51_500, 52_001, 50_000)).toMatchObject({ outcome: 'pending_approval' });
    // An Owner and an Admin change it directly.
    for (const person of [t.owner, t.admin]) {
      expect(await as(t, person, () => budgetEdit(100, 5000))).toMatchObject({
        outcome: 'queued',
        selfApproved: true,
      });
    }
  });

  it('a cut by a person never needs approval, however large, and is logged', async () => {
    const t = await team(10_000_000);
    for (const person of [t.owner, t.admin, t.editor]) {
      for (const [from, to, dayStart] of [
        [50_000, 1, 50_000],
        [100, 79, 100],
        // Less than now, though more than this morning: somebody had raised it.
        [5000, 4000, 100],
      ] as const) {
        expect(await as(t, person, () => budgetEdit(from, to, dayStart))).toMatchObject({
          outcome: 'queued',
          selfApproved: false,
        });
        expect((await activityOf(database, t.businessId)).at(-1)).toMatchObject({
          action: 'action.queued',
          actorUserId: person.userId,
          metadata: { actionType: 'meta.test_budget' },
        });
      }
    }
    // Back to what it was this morning is no raise; beyond it is measured from the morning.
    expect(await as(t, t.editor, () => budgetEdit(50, 100, 100))).toMatchObject({
      outcome: 'queued',
    });
    expect(await as(t, t.editor, () => budgetEdit(50, 121, 100))).toMatchObject({
      outcome: 'pending_approval',
    });
  });

  it('is the business’s own limit; in another currency only the percentage counts', async () => {
    const t = await team(10_000_000);
    const edit = (to: number) => as(t, t.editor, () => budgetEdit(1000, to));
    await setting(t, APPROVAL_LIMITS_SETTING, {
      budgetChangePerDay: inr(100),
    });
    expect(await edit(1100)).toMatchObject({ outcome: 'queued' });
    expect(await edit(1101)).toMatchObject({ outcome: 'pending_approval' });
    await setting(t, APPROVAL_LIMITS_SETTING, {
      budgetChangePerDay: { amountMinor: 1, currency: 'USD' },
    });
    expect(await edit(1200)).toMatchObject({ outcome: 'queued' });
    expect(await edit(1201)).toMatchObject({ outcome: 'pending_approval' });
  });

  it('the AI on Autopilot stays within the amount and the percentage', async () => {
    const t = await team(10_000_000);
    await autonomy(t, 'autopilot');
    await setting(t, AUTOPILOT_LIMITS_SETTING, {
      maxSpend: inr(9_000_000),
      allowLiveChanges: true,
    });
    const edit = (from: number, to: number) =>
      asAi(database, t.businessId, t.owner, () => budgetEdit(from, to));
    expect(await edit(20_000, 22_000)).toMatchObject({ outcome: 'queued' });
    expect(await edit(20_000, 22_001)).toMatchObject({ outcome: 'pending_approval' });
    expect(await edit(1000, 1300)).toMatchObject({ outcome: 'pending_approval' });
    // Its cuts too: small ones run, large ones wait.
    expect(await edit(20_000, 18_000)).toMatchObject({ outcome: 'queued' });
    expect(await edit(20_000, 17_999)).toMatchObject({ outcome: 'pending_approval' });
    expect(await edit(1000, 700)).toMatchObject({ outcome: 'pending_approval' });
  });
});

describe('a change to a live budget, by percentage (no amount set)', () => {
  const byPercentage = (t: Team) =>
    setting(t, APPROVAL_LIMITS_SETTING, { budgetChangePerDay: null });

  it('goes straight through within 20 % in a day; more needs an Owner or Admin', async () => {
    const t = await team(100_000);
    await byPercentage(t);
    for (const to of [120, 79, 100]) {
      expect(await as(t, t.editor, () => budgetEdit(100, to))).toMatchObject({
        outcome: 'queued',
        selfApproved: false,
      });
    }
    expect(await as(t, t.editor, () => budgetEdit(100, 121))).toMatchObject({
      outcome: 'pending_approval',
    });
    expect(await as(t, t.admin, () => budgetEdit(100, 200))).toMatchObject({
      outcome: 'queued',
      selfApproved: true,
    });
  });

  it('several small changes in one day add up', async () => {
    const t = await team(100_000);
    await byPercentage(t);
    expect(await as(t, t.editor, () => budgetEdit(115, 125, 100))).toMatchObject({
      outcome: 'pending_approval',
    });
  });

  it('the percentage is a business setting; an unreadable one means 20', async () => {
    const t = await team(100_000);
    await byPercentage(t);
    await setting(t, AD_BUDGET_CHANGE_SETTING, 50);
    expect(await as(t, t.editor, () => budgetEdit(100, 150))).toMatchObject({ outcome: 'queued' });
    await setting(t, AD_BUDGET_CHANGE_SETTING, 'any');
    expect(await as(t, t.editor, () => budgetEdit(100, 121))).toMatchObject({
      outcome: 'pending_approval',
    });
  });

  it('obeys the monthly limit when it goes up; a cut is never refused', async () => {
    const t = await team(3100);
    await refused(as(t, t.owner, () => budgetEdit(100, 101)));
    // The limit was lowered after the campaign started: less is still allowed.
    expect(await as(t, t.owner, () => budgetEdit(300, 250))).toMatchObject({ outcome: 'queued' });
  });
});

describe('the AI', () => {
  const ai = (t: Team, fn: () => Promise<unknown>) => asAi(database, t.businessId, t.owner, fn);
  const stop = () => gateway.execute({ type: 'meta.test_pause', input: {}, reason: 'too costly' });

  it('Manual and Assist: every change to an ad needs approval, however small', async () => {
    const t = await team(100_000);
    for (const level of ['manual', 'assist'] as const) {
      await autonomy(t, level);
      for (const to of [101, 99, 50]) {
        expect(await ai(t, () => budgetEdit(100, to))).toMatchObject({
          outcome: 'pending_approval',
        });
      }
      expect(await ai(t, stop)).toMatchObject({ outcome: 'pending_approval' });
    }
    // A person pauses without asking.
    expect(await as(t, t.editor, stop)).toMatchObject({ outcome: 'queued' });
  });

  it('Assist with the rule turned off: small changes run, large ones still wait', async () => {
    const t = await team(100_000);
    await autonomy(t, 'assist');
    await setting(t, AD_ASSIST_APPROVAL_SETTING, false);
    expect(await ai(t, () => budgetEdit(100, 110))).toMatchObject({ outcome: 'queued' });
    expect(await ai(t, () => budgetEdit(100, 130))).toMatchObject({ outcome: 'pending_approval' });
    // Launching a campaign is not a small change: V1 plan 9.7.
    const id = await draft(t, 10);
    expect(await ai(t, () => launch(id, 10))).toMatchObject({ outcome: 'pending_approval' });
  });

  it('Autopilot: only within its limits and never more than the daily change', async () => {
    const t = await team(100_000);
    await autonomy(t, 'autopilot');
    expect(await ai(t, () => budgetEdit(100, 110))).toMatchObject({ outcome: 'pending_approval' });
    await setting(t, AUTOPILOT_LIMITS_SETTING, { maxSpend: inr(1000), allowLiveChanges: true });
    expect(await ai(t, () => budgetEdit(100, 110))).toMatchObject({ outcome: 'queued' });
    expect(await ai(t, () => budgetEdit(100, 130))).toMatchObject({ outcome: 'pending_approval' });
    expect(await ai(t, () => budgetEdit(1000, 1100))).toMatchObject({
      outcome: 'pending_approval',
    });
  });

  it('a job of the system never changes an ad by itself', async () => {
    const t = await team(100_000);
    expect(await system(t, () => budgetEdit(100, 101))).toMatchObject({
      outcome: 'pending_approval',
    });
  });
});

describe('an action on ads', () => {
  it('cannot be defined without telling the guardrails what it does', () => {
    expect(() =>
      defineAction({ ...base, type: 'meta.forgets', needsApproval: true, input: z.object({}) }),
    ).toThrow('declare adAction');
  });
});
