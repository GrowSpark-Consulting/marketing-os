/** GET and PATCH …/autonomy (D39): who may, what is refused, and that every action of the API has a rule that fits it. */
import {
  AUTONOMY_LEVELS,
  autonomySchema,
  hasPermission,
  policyRulesSchema,
  ROLES,
} from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiActionRegistry } from '../services/actions.js';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
afterAll(() => h.close());
const owner = h.user('auto-owner');
const admin = h.user('auto-admin');
const editor = h.user('auto-editor');
const viewer = h.user('auto-viewer');
const stranger = h.user('auto-stranger');
let id: string;
beforeAll(async () => {
  id = (await h.createBusiness(owner, 'Autonomy Co')).id;
  await h.addMember(id, owner, admin, 'admin');
  await h.addMember(id, owner, editor, 'editor');
  await h.addMember(id, owner, viewer, 'viewer');
  await h.createBusiness(stranger, 'Somebody else');
});
const get = (user: TestUser) =>
  request(h.app)
    .get(`/api/v1/businesses/${id}/autonomy`)
    .set('Authorization', `Bearer ${user.token}`);
const patch = (user: TestUser, body: object) =>
  request(h.app)
    .patch(`/api/v1/businesses/${id}/autonomy`)
    .set('Authorization', `Bearer ${user.token}`)
    .send(body);

describe('…/autonomy', () => {
  it('every member sees it; an Owner and an Admin change it', async () => {
    const seen = await get(viewer);
    expect(seen.status).toBe(200);
    expect(autonomySchema.parse(seen.body).autonomyLevel).toBe('assist');
    const people = { limits: { autopilotPeople: 200, budgetChangePercentPerDay: 10 } };
    for (const [user, body] of [
      [owner, { autonomyLevel: 'autopilot' }],
      [admin, people],
    ] as const) {
      const res = await patch(user, body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    expect((await get(viewer)).body).toMatchObject({ autonomyLevel: 'autopilot', ...people });
  });

  it('refuses the wrong role, another business and nonsense, and changes nothing', async () => {
    const before = (await get(owner)).body as unknown;
    const body = { autonomyLevel: 'manual' };
    for (const user of [editor, viewer]) {
      expectError(await patch(user, body), 403, 'FORBIDDEN', 'role_not_allowed');
    }
    expectError(await patch(stranger, body), 404, 'NOT_FOUND');
    expectError(await get(stranger), 404, 'NOT_FOUND');
    for (const wrong of [
      {},
      { autonomyLevel: 'full' },
      { limits: { budgetChangePercentPerDay: 101 } },
      { limits: { budgetChangePercentPerDay: null } },
      // Gone since 30 Dec 2026: an Editor's broadcast always waits (D39).
      { limits: { broadcastPeople: 10 } },
      { limits: { budgetChangePerDay: { amountMinor: -1, currency: 'INR' } } },
      { limits: { budgetChangePerDay: { amountMinor: 10.5, currency: 'INR' } } },
      { limits: { other: 1 } },
      { approvalExpiryHours: 721 },
      { materialChanges: ['typo_fixed', 'typo_fixed'] },
      { policy: [] },
    ]) {
      expectError(await patch(owner, wrong), 400, 'VALIDATION_ERROR');
    }
    expect((await get(owner)).body).toEqual(before);
  });
});

it('every action the API can run has a rule, and it fits who may ask and what the action is', async () => {
  const actions = apiActionRegistry({
    ai: h.ai,
    queues: h.queues,
    campaignDrafts: { launchPlan: () => Promise.reject(new Error('not used')) },
    platform: h.database.platform,
    now: () => new Date(),
  });
  const rows = new Map(
    (await h.database.platform.listActionPolicies()).map((row) => [row.actionType, row]),
  );
  for (const type of actions.types().filter((name) => !name.startsWith('test.'))) {
    const action = actions.get(type);
    const row = rows.get(type);
    if (action === undefined || row === undefined) throw new Error(`${type}: no rule`);
    const rules = policyRulesSchema.parse(row.rules);
    for (const level of AUTONOMY_LEVELS) {
      for (const role of ROLES) {
        if (role === 'viewer') continue;
        const allowed = hasPermission(role, action.permission);
        expect(rules[level][role] !== 'never', `${type} ${role}`).toBe(allowed);
      }
      // An approval-class action never simply runs for an Editor, the AI or a job.
      if (action.needsApproval) {
        for (const actor of ['editor', 'ai', 'system'] as const) {
          expect(rules[level][actor], `${type} ${actor}`).not.toBe('runs');
        }
      }
    }
    expect(row.recentLogin, type).toBe(action.permission === 'business.owner');
  }
});
