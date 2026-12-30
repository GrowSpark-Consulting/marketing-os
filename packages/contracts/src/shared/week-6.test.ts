import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_ACTIONS,
  ACTIVITY_MODULE_PREFIXES,
  listActivityQuerySchema,
  type ActivityModule,
} from './activity.js';
import { updateAutonomyRequestSchema } from './approval-policy.js';
import { domainTakenDetailsSchema } from './domain-claims.js';
import {
  broadcastInputSchema,
  MODULE_ACTION_TYPES,
  planApproveInputSchema,
} from './module-actions.js';
import { updateNotificationPreferencesRequestSchema } from './notifications.js';

const uuid = '0193b8a0-0000-7000-8000-000000000000';

describe('the activity log by part of the app', () => {
  const modules = Object.entries(ACTIVITY_MODULE_PREFIXES) as [
    ActivityModule,
    { actions: readonly string[]; requests: readonly string[] },
  ][];
  it('every entry is in exactly one part', () => {
    for (const action of ACTIVITY_ACTIONS.filter((name) => !name.startsWith('test.'))) {
      const found = modules.filter(([, { actions }]) => actions.some((p) => action.startsWith(p)));
      expect(
        found.map(([name]) => name),
        action,
      ).toHaveLength(1);
    }
  });
  it('the approvals of every coming action are in exactly one part', () => {
    for (const type of MODULE_ACTION_TYPES) {
      const found = modules.filter(([, { requests }]) => requests.some((p) => type.startsWith(p)));
      expect(
        found.map(([name]) => name),
        type,
      ).toHaveLength(1);
    }
    expect(listActivityQuerySchema.safeParse({ module: 'website' }).success).toBe(true);
    expect(listActivityQuerySchema.safeParse({ module: 'web' }).success).toBe(false);
  });
});

describe('plans and broadcasts', () => {
  const plan = {
    planId: uuid,
    version: 1,
    startsOn: '2027-01-01',
    endsOn: '2027-01-31',
    maxItems: 12,
  };
  it('a plan has an order, at most 62 days and at least one item', () => {
    expect(planApproveInputSchema.safeParse(plan).success).toBe(true);
    expect(planApproveInputSchema.safeParse({ ...plan, endsOn: '2027-03-03' }).success).toBe(true);
    for (const wrong of [
      { endsOn: '2026-12-31' },
      { endsOn: '2027-03-04' },
      { startsOn: '1 January' },
      { maxItems: 0 },
      { version: 0 },
      { extra: true },
    ]) {
      expect(planApproveInputSchema.safeParse({ ...plan, ...wrong }).success).toBe(false);
    }
  });
  it('a broadcast always names its list of people', () => {
    expect(broadcastInputSchema.safeParse({ broadcastId: uuid, version: 1 }).success).toBe(false);
  });
});

it('empty changes are refused; a taken address never says whose it is', () => {
  expect(updateAutonomyRequestSchema.safeParse({}).success).toBe(false);
  expect(
    updateAutonomyRequestSchema.safeParse({ limits: { budgetChangePerDay: null } }).success,
  ).toBe(true);
  expect(updateNotificationPreferencesRequestSchema.safeParse({ email: {} }).success).toBe(false);
  expect(domainTakenDetailsSchema.safeParse({ reason: 'domain_taken' }).success).toBe(true);
  expect(
    domainTakenDetailsSchema.safeParse({ reason: 'domain_taken', businessId: uuid }).success,
  ).toBe(false);
});
