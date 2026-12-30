import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { moduleMetricsReportedEventSchema } from './events.js';
import { explainDashboardRequestSchema, mainDashboardQuerySchema } from './main-dashboard.js';
import {
  changePercent,
  costPer,
  METRIC_MODULES,
  METRICS,
  MODULE_METRICS,
  moduleMetricsSchema,
  percentOf,
} from './metrics.js';

const docs = readFileSync(
  fileURLToPath(new URL('../../../../docs/metrics.md', import.meta.url)),
  'utf8',
);
/** The rows of the table under a heading, as cells. */
const table = (heading: string) =>
  (docs.split(`## ${heading}\n`)[1]?.split('\n## ')[0] ?? '')
    .split('\n')
    .filter((line) => /^\| `/.test(line))
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );

describe('docs/metrics.md', () => {
  it('explains every number with the label and the days of the code', () => {
    const days = { business: 'Business', ad_account: 'Ad account' };
    expect(table('The numbers').map(([key, label, , , day]) => [key, label, day])).toEqual(
      Object.entries(METRICS).map(([key, m]) => [`\`${key}\``, m.label, days[m.days]]),
    );
  });
  it('lists every number a module can report', () => {
    expect(
      table('What the modules report').map(([module, key, label]) => [module, key, label]),
    ).toEqual(
      METRIC_MODULES.flatMap((module) =>
        Object.entries<{ label: string }>(MODULE_METRICS[module]).map(([key, m]) => [
          `\`${module}\``,
          `\`${key}\``,
          m.label,
        ]),
      ),
    );
  });
});

describe('the sums', () => {
  it('have no value where there is nothing to divide by', () => {
    expect(percentOf(1, 3)).toBe(33.3);
    expect(percentOf(1, 0)).toBeNull();
    expect(costPer(1000, 3)).toBe(333);
    expect(costPer(1000, 0)).toBeNull();
    expect(changePercent(15, 10)).toBe(50);
    expect(changePercent(0, 10)).toBe(-100);
    expect(changePercent(10, 0)).toBeNull();
    expect(changePercent(null, 10)).toBeNull();
  });
});

describe('what a module reports', () => {
  const day = { module: 'messaging', date: '2027-01-05', asOf: '2027-01-05T10:00:00.000Z' };
  const ok = (metrics: object[], more: object = {}) =>
    moduleMetricsSchema.safeParse({ ...day, metrics, ...more }).success;

  it('is a day with known numbers, money with its currency', () => {
    expect(ok([{ key: 'sent', value: 10 }])).toBe(true);
    expect(
      ok([
        { key: 'spend', value: 500, currency: 'INR' },
        { key: 'spend', value: 7, currency: 'USD' },
      ]),
    ).toBe(true);
  });
  it('refuses what cannot be added up later', () => {
    expect(ok([])).toBe(false);
    expect(ok([{ key: 'visitors', value: 1 }])).toBe(false);
    expect(ok([{ key: 'constructor', value: 1 }])).toBe(false);
    expect(ok([{ key: 'sent', value: -1 }])).toBe(false);
    expect(ok([{ key: 'sent', value: 1.5 }])).toBe(false);
    expect(ok([{ key: 'sent', value: 1, currency: 'INR' }])).toBe(false);
    expect(ok([{ key: 'spend', value: 1 }])).toBe(false);
    expect(
      ok([
        { key: 'sent', value: 1 },
        { key: 'sent', value: 2 },
      ]),
    ).toBe(false);
    expect(ok([{ key: 'sent', value: 1 }], { date: '2027-02-30' })).toBe(false);
  });
  it('travels in the common envelope', () => {
    const id = '0193b8a0-0000-7000-8000-000000000000';
    const event = {
      id,
      type: 'module.metrics_reported',
      version: 1,
      businessId: id,
      occurredAt: day.asOf,
      source: 'messaging',
      entityId: id,
      data: { ...day, metrics: [{ key: 'sent', value: 10 }] },
    };
    expect(moduleMetricsReportedEventSchema.safeParse(event).success).toBe(true);
    expect(moduleMetricsReportedEventSchema.safeParse({ ...event, source: 'ads' }).success).toBe(
      false,
    );
  });
});

describe('the period of the dashboard', () => {
  const query = (from?: string, to?: string) =>
    mainDashboardQuerySchema.safeParse({ ...(from && { from }), ...(to && { to }) }).success;
  it('is both days or neither, in order, and at most 366 days', () => {
    expect(mainDashboardQuerySchema.parse({})).toEqual({ attribution: 'last' });
    expect(query('2027-01-01', '2027-01-01')).toBe(true);
    expect(query('2027-01-01')).toBe(false);
    expect(query(undefined, '2027-01-01')).toBe(false);
    expect(query('2027-01-02', '2027-01-01')).toBe(false);
    expect(query('2027-01-01', '2028-01-01')).toBe(true);
    expect(query('2027-01-01', '2028-01-02')).toBe(false);
    const explain = { metric: 'leads', from: '2027-01-01', to: '2028-01-02' };
    expect(explainDashboardRequestSchema.safeParse(explain).success).toBe(false);
  });
});
