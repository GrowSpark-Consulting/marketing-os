/**
 * "Explain" on a number of the main dashboard (V1 plan 3.9; Week 8; D46). The question and the check of the answer are in
 * packages/ai (dashboard-explain.ts); here: what the AI may know.
 *
 * That is what the dashboard itself shows, for this period and the one before: numbers, the names of sources and campaigns.
 * Never a contact, a message or anything else about a person. It only writes text (CLAUDE.md rule 21).
 */
import {
  METRICS,
  type DashboardExplainMetric,
  type DashboardExplanation,
  type ExplainDashboardRequest,
  type FunnelStep,
  type LeadFunnelRow,
  type MainDashboard,
  type Money,
} from '@marketing-os/contracts';
import { explainNumber, MAIN_DASHBOARD_EXPLAIN_AI_TASK, type Ai } from '@marketing-os/ai';
import { ConflictError } from '@marketing-os/core';
import { moneyText } from './ad-spend.js';
import { createExplanations } from './explanations.js';
import { readMainDashboard } from './main-dashboard.js';
import { asked, unusable } from './meta/campaign-ai.js';
import { changeText, dayText } from './meta/meta-explain.js';

const BY_HAND = 'compare the numbers of your sources and campaigns yourself.';
/** Enough to tell the story. */
const ROWS_TOLD = 12;

const MONEY = ['spend', 'costPerLead', 'revenue', 'costPerCustomer'] as const;
type MoneyMetric = (typeof MONEY)[number];
const STEP_OF: Partial<Record<DashboardExplainMetric, FunnelStep['step']>> = {
  leads: 'leads',
  customers: 'customers',
  reached: 'reached',
  engaged: 'engaged',
  replies: 'replies',
};
const MONEY_LABEL: Record<MoneyMetric, { label: string; meaning: string }> = {
  spend: METRICS.spend,
  costPerLead: METRICS.cost_per_lead,
  revenue: METRICS.revenue,
  costPerCustomer: METRICS.cost_per_customer,
};
const isMoney = (metric: DashboardExplainMetric): metric is MoneyMetric =>
  (MONEY as readonly string[]).includes(metric);

const amount = (money: Money | null) => (money === null ? 'none' : moneyText(money));
const plain = (n: number | null) =>
  n === null ? 'not measured' : new Intl.NumberFormat('en-IN').format(n);
const line = (label: string, now: string, before: string, change?: number | null) =>
  `${label}: ${now} (before: ${before}${change === undefined ? '' : `, ${changeText(change)}`})`;

/** One source or campaign, in both periods. */
function told(name: string, now: LeadFunnelRow | undefined, before: LeadFunnelRow | undefined) {
  const revenue = (row: LeadFunnelRow | undefined) =>
    row === undefined || row.revenue.length === 0
      ? 'none'
      : row.revenue.map(moneyText).join(' and ');
  const counts = (key: 'leads' | 'contacted' | 'customers') =>
    line(key, plain(now?.[key] ?? 0), plain(before?.[key] ?? 0));
  return `${name}: ${[counts('leads'), counts('contacted'), counts('customers'), line('revenue', revenue(now), revenue(before))].join('; ')}`;
}

function factsOf(
  subject: { label: string; meaning: string },
  view: MainDashboard,
  before: MainDashboard,
): string[] {
  const { period, previousPeriod, headline, funnel, leadFunnel, metaAds, modules } = view;
  const days = view.leadsOverTime.buckets;
  const lines = [
    `The period: ${dayText(period.from)} to ${dayText(period.to)}.`,
    `The period before, as long: ${dayText(previousPeriod.from)} to ${dayText(previousPeriod.to)}.`,
    `The number to explain: ${subject.label}. ${subject.meaning}`,
    `Customers and revenue count for the ${view.attribution} time the person got in touch before buying.`,
    '',
    'The whole business:',
    ...funnel.map(
      (s) => `${line(s.label, plain(s.value), plain(s.previous), s.change)}. ${s.note}`,
    ),
  ];
  for (const { currency, ...numbers } of headline.money) {
    lines.push('', `Money in ${currency}:`);
    for (const metric of MONEY) {
      const { value, previous, change } = numbers[metric];
      lines.push(line(MONEY_LABEL[metric].label, amount(value), amount(previous), change));
    }
  }
  const sources = new Set(
    [...leadFunnel.bySource, ...before.leadFunnel.bySource].map((row) => row.label),
  );
  if (sources.size > 0) lines.push('', 'By where people came from:');
  for (const label of sources) {
    const of = (from: MainDashboard) => from.leadFunnel.bySource.find((row) => row.label === label);
    lines.push(told(label, of(view), of(before)));
  }
  const campaigns = new Map(
    [...leadFunnel.byCampaign, ...before.leadFunnel.byCampaign].map((row) => [
      row.campaignId,
      row.name,
    ]),
  );
  if (campaigns.size > 0) lines.push('', 'By campaign on Facebook and Instagram:');
  for (const [id, name] of [...campaigns].slice(0, ROWS_TOLD)) {
    const of = (from: MainDashboard) =>
      from.leadFunnel.byCampaign.find((row) => row.campaignId === id);
    const spent = (from: MainDashboard) => {
      const spend = of(from)?.spend;
      return spend === undefined ? 'none' : moneyText(spend);
    };
    lines.push(
      `${told(`Campaign "${name}"`, of(view), of(before))}; ${line('spend', spent(view), spent(before))}`,
    );
  }
  if (campaigns.size > ROWS_TOLD) {
    lines.push(`${String(campaigns.size - ROWS_TOLD)} more campaigns are not listed.`);
  }
  lines.push('');
  if (metaAds.status !== 'ready') lines.push('There are no Facebook or Instagram ads yet.');
  for (const { module, status } of modules) {
    if (status === 'not_set_up') lines.push(`Not set up yet: ${module}.`);
  }
  if (days.length < 7) lines.push(`Only ${String(days.length)} days.`);
  return lines;
}

export function createDashboardExplain(options: {
  ai: Pick<Ai, 'generateJson'>;
  /** Brings the daily numbers up to date (MetricsRollups.refresh). */
  refresh: () => Promise<void>;
  now: () => Date;
}) {
  const { ai, refresh, now } = options;
  const keep = createExplanations(now);

  return async (input: ExplainDashboardRequest): Promise<DashboardExplanation> => {
    const { metric, attribution, from, to } = input;
    const period = { from, to };
    await refresh();
    const view = await readMainDashboard({ ...period, attribution }, now());
    const own = view.headline.money[0]?.currency ?? 'INR';
    const currency = input.currency ?? own;

    const step = view.funnel.find((s) => s.step === STEP_OF[metric]);
    const numbers = view.headline.money.find((m) => m.currency === currency);
    const [now_, before] = isMoney(metric)
      ? [numbers?.[metric].value?.amountMinor, numbers?.[metric].previous?.amountMinor]
      : [step?.value, step?.previous];
    if ((now_ ?? 0) === 0 && (before ?? 0) === 0) {
      throw new ConflictError('There are no numbers in this period yet, so nothing to explain.', {
        details: { reason: 'no_numbers' },
      });
    }
    const subject = isMoney(metric)
      ? { ...MONEY_LABEL[metric], label: `${MONEY_LABEL[metric].label} in ${currency}` }
      : { label: step?.label ?? metric, meaning: step?.note ?? '' };

    const answer = await keep(
      { metric: `main.${metric}.${attribution}`, currency, period },
      async () => {
        const last = await readMainDashboard({ ...view.previousPeriod, attribution }, now());
        const facts = factsOf(subject, view, last);
        const text = await asked(BY_HAND, () =>
          explainNumber(ai, {
            number: subject.label,
            facts,
            task: MAIN_DASHBOARD_EXPLAIN_AI_TASK,
          }),
        );
        if (text === null) throw unusable(BY_HAND);
        return text;
      },
    );
    return {
      metric,
      period,
      previousPeriod: view.previousPeriod,
      currency,
      attribution,
      ...answer,
    };
  };
}
