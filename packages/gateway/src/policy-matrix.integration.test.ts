/**
 * Every rule of V1 plan 9.7 (D39), for each autonomy level and each who-asks, through the real gateway on the real
 * policy table. What must happen is written down here a second time, by hand: a change of a rule in a migration has to be
 * made here too, on purpose. Then the limits, the floors no rule can lower, and the check on approve.
 */
import {
  AUTONOMY_LEVELS,
  POLICY_ACTORS,
  policyRulesSchema,
  type AutonomyLevelName,
  type PolicyActor,
} from '@marketing-os/contracts';
import { AppError, getContext } from '@marketing-os/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createActionRegistry, defineAction } from './actions.js';
import type { AdAction } from './ad-guardrails.js';
import { createApprovals } from './approvals.js';
import { getAutonomy, updateAutonomy } from './autonomy.js';
import { createGateway } from './gateway.js';
import { testBroadcastJob } from './jobs/test-broadcast.js';
import type { PolicySource } from './policy-table.js';
import { monthlySpendLimitSetting } from './settings.js';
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

/**
 * r: runs. c: runs after the person confirmed its summary. l: within limits, else approval (nothing is set here: approval).
 * a: approval. n: refused.
 */
type Cell = 'r' | 'c' | 'l' | 'a' | 'n';
/** owner, admin, editor, system; then the AI on Manual, Assist and Autopilot. */
type Row = [people: string, ai: string];
const APPROVAL_CLASS = new Set([
  'meta.campaign.publish',
  'whatsapp.broadcast',
  'email.broadcast',
  'site.publish',
  'domain.go_live',
  'social.content_plan.approve',
  'blog.topic_plan.approve',
  'social.post.publish_live_change',
  'automation.activate',
  'automation.ai_edit',
  'scheduled_task.change',
]);
const EXPECTED: Record<string, Row> = {
  // Spends money. Raises and cuts of a budget: BUDGETS below.
  'meta.campaign.publish': ['rraa', 'aal'],
  'meta.campaign.budget': ['rrla', 'aal'],
  'meta.campaign.resume': ['rrra', 'aal'],
  'meta.campaign.retry': ['rrra', 'aal'],
  'meta.campaign.delete_created': ['rrra', 'aal'],
  // A pause saves money: people and the system at once; the AI always asks (D30).
  'meta.campaign.pause': ['rrrr', 'aaa'],
  'meta.campaigns.pause_all': ['rrnr', 'aaa'],
  // Reaches many people.
  'whatsapp.broadcast': ['ccaa', 'aal'],
  'email.broadcast': ['ccaa', 'aal'],
  // The AI's websites always wait.
  'site.publish': ['ccaa', 'aaa'],
  'domain.go_live': ['ccaa', 'aaa'],
  // Plans are approved by people.
  'social.content_plan.approve': ['rraa', 'aaa'],
  'blog.topic_plan.approve': ['rraa', 'aaa'],
  // Changes something live.
  'social.post.publish_live_change': ['rraa', 'aal'],
  'automation.activate': ['rraa', 'aal'],
  'automation.ai_edit': ['rraa', 'aal'],
  'scheduled_task.change': ['rraa', 'aal'],
  // No approval, logged. On Manual the AI only drafts.
  'social.post.publish_planned': ['rrrr', 'arr'],
  'blog.post.publish_planned': ['rrrr', 'arr'],
  'automation.run': ['rrrr', 'arr'],
  'lead.instant_reply': ['rrrr', 'arr'],
  'brain.write_field': ['rrrr', 'rrr'],
  // Week 4 day 24 (Developer B): writes a website draft only; publishing is site.publish.
  'site.generate': ['rrrr', 'rrr'],
  'drafts.save': ['rrrr', 'rrr'],
  'reports.show': ['rrrr', 'rrr'],
  // Owner only, after a recent sign-in.
  'connection.change': ['rnnn', 'nnn'],
  'business.delete': ['rnnn', 'nnn'],
  'business.cancel_deletion': ['rnnn', 'nnn'],
  'contacts.erase': ['rnnn', 'nnn'],
};
/** The actions that ask for a confirmation have the rule `confirm`, and only they. */
const CONFIRMED = Object.keys(EXPECTED).filter((type) => EXPECTED[type]?.[0].startsWith('cc'));
const OWNER_ONLY = Object.keys(EXPECTED).filter((type) => EXPECTED[type]?.[0] === 'rnnn');

function expected(type: string, level: AutonomyLevelName, actor: PolicyActor): Cell {
  const [people, ai] = EXPECTED[type] ?? ['', ''];
  const cell =
    actor === 'ai'
      ? ai[AUTONOMY_LEVELS.indexOf(level)]
      : people[['owner', 'admin', 'editor', 'system'].indexOf(actor)];
  return cell as Cell;
}

/** A stand-in for each action, of the class and permission of the real one. The input sets what it measures. */
const inputSchema = z.strictObject({
  people: z.int().optional(),
  /** Rupees a day: now, and what it becomes. */
  budget: z.tuple([z.int(), z.int()]).optional(),
});
type Input = z.infer<typeof inputSchema>;
const AD_ACCOUNT = 'act_1';
const adOf = (type: string, { budget }: Input): AdAction => ({
  adAccountExternalId: AD_ACCOUNT,
  currency: 'INR',
  campaignDraftId: null,
  // The numbers one by one, and the monthly limit: ad-guardrails.integration.test.ts.
  budget: null,
  ...(budget === undefined
    ? {}
    : {
        budget: {
          type: 'daily' as const,
          amountMinor: budget[1] * 100,
          start: new Date(),
          end: null,
          timezone: 'Asia/Kolkata',
        },
        budgetChange: { currentMinor: budget[0] * 100, dayStartMinor: budget[0] * 100 },
      }),
  ...(type.includes('pause') ? { pausesLive: true as const } : {}),
});
const standIn = (type: string) =>
  defineAction<Input, typeof testBroadcastJob.schema>({
    type,
    permission: OWNER_ONLY.includes(type) ? 'business.owner' : 'drafts.write',
    needsApproval: APPROVAL_CLASS.has(type),
    input: inputSchema,
    job: testBroadcastJob,
    toJobPayload: (_input, base) => ({ ...base, recipients: 1 }),
    describe: () => ({ title: type, summary: '', details: [] }),
    ...(CONFIRMED.includes(type) ? { confirmation: () => Promise.resolve({ shown: type }) } : {}),
    limits: (input) => ({
      changesLive: true,
      ...(input.people === undefined ? {} : { peopleReached: input.people }),
    }),
    ...(type.startsWith('meta.')
      ? { adAction: (input: Input) => Promise.resolve(adOf(type, input)) }
      : {}),
  });
const actions = createActionRegistry([...Object.keys(EXPECTED), 'module.unknown'].map(standIn));
const platform = database.platform;
const gateway = createGateway({ actions, platform });

type Team = TestBusiness & { people: Record<'owner' | 'admin' | 'editor', Person> };
async function team(level: AutonomyLevelName): Promise<Team> {
  const business = await createTestBusiness(database, `matrix-${level}`);
  const people = {
    owner: business.owner,
    admin: await business.member('admin'),
    editor: await business.member('editor'),
  };
  await database
    .forBusiness(business.businessId)
    .business.updateMany({ data: { autonomyLevel: level } });
  return { ...business, people };
}

function as<T>(t: Team, actor: PolicyActor, work: () => Promise<T>): Promise<T> {
  if (actor === 'ai') return asAi(database, t.businessId, t.owner, work);
  if (actor === 'system') return asSystemTest(database, t.businessId, work);
  return asPerson(database, t.businessId, t.people[actor], work, { recentLogin: true });
}

async function ask(
  t: Team,
  actor: PolicyActor,
  type: string,
  input: Input = {},
  via = gateway,
): Promise<Cell> {
  try {
    const result = await as(t, actor, () => via.execute({ type, input, reason: 'because' }));
    return result.outcome === 'queued' ? 'r' : 'a';
  } catch (error) {
    if (error instanceof AppError && error.status === 403) return 'n';
    const details = (error instanceof AppError ? error.details : undefined) as
      { reason?: string; summary?: { version: string } } | undefined;
    if (details?.reason !== 'confirmation_required') throw error;
    // Nothing happened yet. Confirmed, it runs.
    const summaryVersion = details.summary?.version;
    const confirmed = await as(t, actor, () =>
      via.execute({ type, input, reason: 'because', confirm: true, summaryVersion }),
    );
    expect(confirmed.outcome).toBe('queued');
    return 'c';
  }
}
const limits = (t: Team, change: Parameters<typeof updateAutonomy>[1]) =>
  as(t, 'owner', () => updateAutonomy(platform, change));

const teams = {} as Record<AutonomyLevelName, Team>;
beforeAll(async () => {
  for (const level of AUTONOMY_LEVELS) teams[level] = await team(level);
});

describe('the policy table', () => {
  it('has exactly these rules, each readable', async () => {
    const { policy } = await as(teams.assist, 'editor', () => getAutonomy(platform));
    expect(policy.map((row) => row.actionType).sort()).toEqual(Object.keys(EXPECTED).sort());
    expect(await platform.listActionPolicies()).toHaveLength(policy.length);
    expect(
      policy
        .filter((row) => row.recentLogin)
        .map((row) => row.actionType)
        .sort(),
    ).toEqual([...OWNER_ONLY].sort());
  });

  it('says `confirm` exactly where a person confirms first', async () => {
    for (const { actionType, rules } of await platform.listActionPolicies()) {
      const levels = policyRulesSchema.parse(rules);
      for (const level of AUTONOMY_LEVELS) {
        for (const actor of ['owner', 'admin'] as const) {
          expect(levels[level][actor] === 'confirm', `${actionType} ${level} ${actor}`).toBe(
            CONFIRMED.includes(actionType),
          );
        }
      }
    }
  });

  describe.each(AUTONOMY_LEVELS)('%s', (level) => {
    it.each(Object.keys(EXPECTED))('%s', async (type) => {
      const got: Record<string, Cell> = {};
      const want: Record<string, Cell> = {};
      for (const actor of POLICY_ACTORS) {
        got[actor] = await ask(teams[level], actor, type);
        const cell = expected(type, level, actor);
        // No limit is set for these teams, so nothing is within one.
        want[actor] = cell === 'l' ? 'a' : cell;
      }
      expect(got).toEqual(want);
    });
  });

  it('every request is logged, run or not', async () => {
    const t = await team('assist');
    await ask(t, 'owner', 'automation.activate');
    await ask(t, 'editor', 'automation.activate');
    await ask(t, 'admin', 'connection.change');
    const log = (await activityOf(database, t.businessId)).map((entry) => entry.action);
    expect(log.slice(-3)).toEqual(['action.queued', 'approval.requested', 'action.refused']);
  });
});

describe('limits', () => {
  it('Autopilot: within what the business allowed, and not one person more', async () => {
    const t = await team('autopilot');
    const send = (people: number) => ask(t, 'ai', 'whatsapp.broadcast', { people });
    expect(await send(10)).toBe('a');
    await limits(t, { limits: { autopilotPeople: 100 } });
    expect(await send(10)).toBe('a'); // sending is also a live change
    await limits(t, { limits: { autopilotLiveChanges: true } });
    expect([await send(100), await send(101)]).toEqual(['r', 'a']);
    // Never: websites, plans, connected accounts.
    expect(await ask(t, 'ai', 'site.publish')).toBe('a');
    expect(await ask(t, 'ai', 'social.content_plan.approve')).toBe('a');
    expect(await ask(t, 'ai', 'connection.change')).toBe('n');
    // The same limits do nothing on the other levels.
    for (const autonomyLevel of ['assist', 'manual'] as const) {
      await limits(t, { autonomyLevel });
      expect(await send(10)).toBe('a');
    }
  });
});

/** One row of the table, two rules: a raise and a cut (D39, 30 Dec 2026). From and to in rupees a day. */
const BUDGETS: [what: string, budget: [number, number], ...Row][] = [
  ['a raise within 20 % and ₹2,000', [10_000, 12_000], 'rrra', 'aar'],
  ['a raise past 20 %, within ₹2,000', [1000, 1300], 'rraa', 'aaa'],
  ['a raise past ₹2,000, within 20 %', [20_000, 22_500], 'rraa', 'aaa'],
  ['a raise past both', [10_000, 20_000], 'rraa', 'aaa'],
  ['a small cut', [10_000, 9000], 'rrra', 'aar'],
  ['a large cut', [10_000, 1000], 'rrra', 'aaa'],
];
describe('the budget of a running campaign', () => {
  const own = {} as Record<AutonomyLevelName, Team>;
  beforeAll(async () => {
    for (const level of AUTONOMY_LEVELS) {
      const t = await team(level);
      own[level] = t;
      await limits(t, { limits: { autopilotLiveChanges: true } });
      await as(t, 'system', () =>
        getContext().db.businessSetting.create({
          data: {
            businessId: t.businessId,
            key: monthlySpendLimitSetting(AD_ACCOUNT),
            value: { amountMinor: 1_000_000_000, currency: 'INR' },
          },
        }),
      );
    }
  });
  it.each(BUDGETS)('%s', async (_what, budget, people, ai) => {
    for (const level of AUTONOMY_LEVELS) {
      let got = '';
      for (const actor of ['owner', 'admin', 'editor', 'system', 'ai'] as const) {
        got += await ask(own[level], actor, 'meta.campaign.budget', { budget });
      }
      expect(got, level).toBe(people + String(ai[AUTONOMY_LEVELS.indexOf(level)]));
    }
  });
});

describe('floors that no rule can lower', () => {
  const everyone = (outcome: string) =>
    Object.fromEntries(
      AUTONOMY_LEVELS.map((level) => [
        level,
        Object.fromEntries(POLICY_ACTORS.map((actor) => [actor, outcome])),
      ]),
    );
  const via = (type: string, rules: unknown) => {
    const source: PolicySource = {
      getSetting: (key) => platform.getSetting(key),
      listActionPolicies: () =>
        Promise.resolve([
          { actionType: type, label: 'x', group: 'ads', recentLogin: false, rules },
        ]),
    };
    return createGateway({ actions, platform: source });
  };

  it('the AI: no approval-class action by itself on Manual and Assist, only within limits on Autopilot', async () => {
    const open = via('automation.activate', everyone('runs'));
    for (const level of AUTONOMY_LEVELS) {
      expect(await ask(teams[level], 'ai', 'automation.activate', {}, open), level).toBe('a');
    }
  });

  it('nobody but an Owner, with a recent sign-in, does what is for Owners', async () => {
    const open = via('connection.change', everyone('runs'));
    for (const actor of ['admin', 'editor', 'ai'] as const) {
      expect(await ask(teams.autopilot, actor, 'connection.change', {}, open), actor).toBe('n');
    }
    const t = teams.assist;
    const stale = asPerson(database, t.businessId, t.owner, () =>
      gateway.execute({ type: 'connection.change', input: {} }),
    );
    await expect(stale).rejects.toMatchObject({ details: { reason: 'reauth_required' } });
  });

  it('no rule, or one that cannot be read: the class of the action decides', async () => {
    for (const rules of [undefined, 'broken', { assist: {} }]) {
      const broken = via('automation.activate', rules);
      const t = teams.assist;
      expect(await ask(t, 'editor', 'automation.activate', {}, broken)).toBe('a');
      expect(await ask(t, 'ai', 'automation.activate', {}, broken)).toBe('a');
      expect(await ask(t, 'system', 'automation.activate', {}, broken)).toBe('a');
      expect(await ask(t, 'owner', 'automation.activate', {}, broken)).toBe('r');
    }
    expect(await ask(teams.assist, 'editor', 'module.unknown')).toBe('r');
  });
});

it('approving asks the rules again', async () => {
  const t = await team('assist');
  let rules: unknown;
  const source: PolicySource = {
    getSetting: (key) => platform.getSetting(key),
    listActionPolicies: async () =>
      rules === undefined
        ? platform.listActionPolicies()
        : [
            {
              actionType: 'automation.activate',
              label: 'x',
              group: 'ads',
              recentLogin: false,
              rules,
            },
          ],
  };
  const own = createGateway({ actions, platform: source });
  const approvals = createApprovals({ database, actions, platform: source });
  const asked = await as(t, 'editor', () =>
    own.execute({ type: 'automation.activate', input: {} }),
  );
  if (asked.outcome !== 'pending_approval') throw new Error('expected an approval');
  const row = (await platform.listActionPolicies()).find(
    (r) => r.actionType === 'automation.activate',
  );
  const now = structuredClone(row?.rules) as Record<string, Record<string, string>>;
  for (const level of Object.values(now)) level.editor = 'never';
  rules = now;
  const approve = () => as(t, 'admin', () => approvals.approve(asked.approvalId));
  await expect(approve()).rejects.toMatchObject({
    details: { reason: 'action_no_longer_allowed', status: 'pending' },
  });
  rules = undefined;
  expect(await approve()).toMatchObject({ status: 'approved' });
});

describe('changing the level and the limits', () => {
  it('starts with safe values, changes only what was sent, and logs old and new', async () => {
    const t = await team('assist');
    const start = await as(t, 'editor', () => getAutonomy(platform));
    expect(start).toMatchObject({
      autonomyLevel: 'assist',
      limits: {
        budgetChangePerDay: { amountMinor: 200_000, currency: 'INR' },
        budgetChangePercentPerDay: 20,
        autopilotSpend: null,
        autopilotPeople: null,
        autopilotLiveChanges: false,
      },
      approvalExpiryHours: null,
    });
    expect(start.materialChanges).not.toContain('typo_fixed');
    const spend = { amountMinor: 500_000, currency: 'INR' };
    // Two people at the same moment: both changes stay.
    await Promise.all([
      limits(t, { autonomyLevel: 'autopilot', limits: { autopilotSpend: spend } }),
      as(t, 'admin', () =>
        updateAutonomy(platform, {
          limits: { budgetChangePercentPerDay: 15 },
          approvalExpiryHours: 24,
        }),
      ),
    ]);
    const after = await as(t, 'editor', () => getAutonomy(platform));
    expect(after).toMatchObject({
      autonomyLevel: 'autopilot',
      limits: { ...start.limits, autopilotSpend: spend, budgetChangePercentPerDay: 15 },
      approvalExpiryHours: 24,
    });
    const off = await limits(t, {
      limits: { budgetChangePerDay: null, autopilotSpend: null },
      approvalExpiryHours: null,
    });
    expect(off.limits).toMatchObject({ budgetChangePerDay: null, autopilotSpend: null });
    const log = (await activityOf(database, t.businessId)).filter(
      (entry) => entry.action === 'autonomy.changed',
    );
    expect(log).toHaveLength(3);
    expect(log[2]?.metadata).toEqual({
      changes: {
        budgetChangePerDay: { from: start.limits.budgetChangePerDay, to: null },
        autopilotSpend: { from: spend, to: null },
        approvalExpiryHours: { from: 24, to: null },
      },
    });
    // Nothing new: nothing logged.
    await limits(t, { limits: { budgetChangePercentPerDay: 15 } });
    expect((await activityOf(database, t.businessId)).at(-1)?.id).toBe(log[2]?.id);
  });

  it('never by the AI or a job', async () => {
    for (const actor of ['ai', 'system'] as const) {
      const change = as(teams.assist, actor, () =>
        updateAutonomy(platform, { autonomyLevel: 'autopilot' }),
      );
      await expect(change).rejects.toMatchObject({ status: 403 });
    }
  });
});
