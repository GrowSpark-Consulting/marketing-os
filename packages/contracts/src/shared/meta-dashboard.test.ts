import { describe, expect, it } from 'vitest';
import {
  META_DASHBOARD_METRICS,
  explainMetaMetricRequestSchema,
  metaDashboardQuerySchema,
  metaMetricsSchema,
} from './meta-dashboard.js';

const ok = (from?: string, to?: string) => metaDashboardQuerySchema.safeParse({ from, to }).success;

describe('Meta dashboard contract', () => {
  it('takes both days or neither, in order, at most 366 days', () => {
    expect(ok()).toBe(true);
    expect(ok('2027-01-01', '2027-01-01')).toBe(true);
    expect(ok('2027-01-01')).toBe(false);
    expect(ok(undefined, '2027-01-01')).toBe(false);
    expect(ok('2027-01-02', '2027-01-01')).toBe(false);
    expect(ok('2026-01-01', '2027-01-01')).toBe(true);
    expect(ok('2026-01-01', '2027-01-02')).toBe(false);
    expect(ok('2027-02-30', '2027-03-01')).toBe(false);
  });

  it('explains exactly the numbers the dashboard shows', () => {
    // Every click (day 22) is only shown beside the link clicks.
    const shown = Object.keys(metaMetricsSchema.shape).filter((key) => key !== 'allClicks');
    expect([...META_DASHBOARD_METRICS].sort()).toEqual(shown.sort());
    const body = { from: '2027-01-01', to: '2027-01-07' };
    expect(explainMetaMetricRequestSchema.safeParse({ ...body, metric: 'ctr' }).success).toBe(true);
    expect(explainMetaMetricRequestSchema.safeParse({ ...body, metric: 'names' }).success).toBe(
      false,
    );
  });
});
