import type { MetaMetrics } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { changeView, columnsOf, metricText, periodProblem } from './dashboard-model';

const inr = (amountMinor: number) => ({ amountMinor, currency: 'INR' });
const metrics: MetaMetrics = {
  spent: inr(1_250_000),
  impressions: 120_000,
  dailyReach: 4_321,
  dailyFrequency: 1.75,
  clicks: 1_500,
  ctr: 1.25,
  cpm: null,
  leads: 25,
  costPerLead: null,
};

describe('metricText', () => {
  it.each([
    ['spent', '₹12,500.00'],
    ['impressions', '1,20,000'],
    ['dailyFrequency', '1.75'],
    ['ctr', '1.25%'],
    ['leads', '25'],
  ] as const)('writes %s as %s', (metric, text) => {
    expect(metricText(metric, metrics[metric], 'en-IN')).toBe(text);
  });
  it('shows a dash, never a zero, for a number that is not known', () => {
    expect(metricText('costPerLead', metrics.costPerLead, 'en-IN')).toBe('—');
  });
});

describe('changeView', () => {
  it.each([
    // A rise is not always good news.
    ['costPerLead', 20, 'worse'],
    ['costPerLead', -20, 'better'],
    ['cpm', 5, 'worse'],
    ['cpm', -5, 'better'],
    ['leads', 20, 'better'],
    ['leads', -20, 'worse'],
    ['ctr', 3, 'better'],
    ['clicks', -3, 'worse'],
    // Neither: more spend can be the plan.
    ['spent', 40, 'neutral'],
    ['spent', -40, 'neutral'],
    ['dailyFrequency', 10, 'neutral'],
    ['costPerLead', 0, 'neutral'],
  ] as const)('%s by %s %% is %s', (metric, change, meaning) => {
    expect(changeView(metric, change, 'en-IN')?.meaning).toBe(meaning);
  });
  it('says how much and which way in words', () => {
    expect(changeView('leads', 12.5, 'en-IN')?.text).toBe('12.5% higher');
    expect(changeView('costPerLead', -8, 'en-IN')?.text).toBe('8% lower');
    expect(changeView('leads', 0, 'en-IN')?.text).toBe('No change');
  });
  it('says nothing when there was nothing to compare with', () => {
    expect(changeView('leads', null, 'en-IN')).toBeNull();
  });
});

describe('columnsOf', () => {
  const day = (index: number) => ({
    date: new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10),
    spent: inr(100),
    impressions: 0,
    clicks: 0,
    leads: 1,
    costPerLead: inr(100),
  });
  const days = (count: number) => Array.from({ length: count }, (_, index) => day(index));

  it('keeps a column per day while they fit', () => {
    const { by, columns } = columnsOf(days(62), 'leads');
    expect(by).toBe('day');
    expect(columns).toHaveLength(62);
    expect(columns[0]).toEqual({ from: '2027-01-01', to: '2027-01-01', value: 1 });
  });
  it('adds longer periods up by week, and loses no day', () => {
    const { by, columns } = columnsOf(days(66), 'spent');
    expect(by).toBe('week');
    expect(columns).toHaveLength(10);
    expect(columns[0]).toEqual({ from: '2027-01-01', to: '2027-01-07', value: 700 });
    expect(columns.at(-1)).toEqual({ from: '2027-03-05', to: '2027-03-07', value: 300 });
  });
});

describe('periodProblem', () => {
  it.each([
    ['2027-01-01', '2027-01-01', null],
    ['2027-01-01', '2028-01-01', null],
    ['2027-01-01', '2028-01-02', 'Choose at most 366 days.'],
    ['2027-01-02', '2027-01-01', 'Choose a last day that is not before the first one.'],
    ['', '2027-01-01', 'Choose both days.'],
    ['2027-01-01', '', 'Choose both days.'],
  ])('%s to %s: %s', (from, to, problem) => {
    expect(periodProblem({ from, to })).toBe(problem);
  });
});
