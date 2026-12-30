/**
 * "Explain" on a number of the Meta Ads dashboard (Week 3 plan day 21; V1 plan 3.9; D31). The question and
 * the check of the answer are in packages/ai (dashboard-explain.ts); here: what the AI may know, and the
 * copy that is kept so the same question costs credits once in 24 hours (../explanations.ts).
 *
 * The AI gets our stored numbers and the campaigns' names. Never a lead, a contact, an ad account's name or
 * anything else about a person. It only writes text: whatever it suggests, a person does it on the screens
 * that go through the gateway (CLAUDE.md rule 21).
 */
import type {
  ExplainMetaMetricRequest,
  MetaDashboardMetric,
  MetaMetricExplanation,
  MetaMetrics,
  Money,
} from '@marketing-os/contracts';
import { explainNumber, type Ai } from '@marketing-os/ai';
import { ConflictError, ValidationError } from '@marketing-os/core';
import { moneyText } from '../ad-spend.js';
import { createExplanations } from '../explanations.js';
import { dateOf } from './ad-metrics.js';
import { asked, unusable } from './campaign-ai.js';
import {
  campaignsWith,
  changeOf,
  daysOf,
  metricsOf,
  NOTHING,
  numbersByCampaign,
  numbersByDay,
  periodBefore,
  readFatigue,
  totalOf,
  type Period,
} from './meta-dashboard.js';

/** The campaigns that spent most, in both periods together, tell the story. */
const CAMPAIGNS_TOLD = 12;
const BY_HAND = 'compare the numbers of your campaigns yourself.';

const LABEL: Record<MetaDashboardMetric, string> = {
  spent: 'money spent',
  impressions: 'impressions (how often the ads were shown)',
  dailyReach: 'people reached on an average day',
  dailyFrequency: 'frequency (how often one person saw the ads on an average day)',
  clicks: 'link clicks (clicks that lead to the form or the website)',
  ctr: 'click rate (CTR: link clicks per 100 impressions)',
  cpm: 'price of 1,000 impressions (CPM)',
  leads: 'leads',
  costPerLead: 'cost per lead',
};
const METRICS = Object.keys(LABEL) as MetaDashboardMetric[];

export const dayText = (day: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(dateOf(day));

function valueText(metric: MetaDashboardMetric, value: Money | number | null): string {
  if (value === null) return 'none';
  if (typeof value !== 'number') return moneyText(value);
  const text = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(value);
  return metric === 'ctr' ? `${text} %` : text;
}

export const changeText = (percent: number | null) =>
  percent === null
    ? 'cannot be compared'
    : percent === 0
      ? 'the same'
      : `${percent > 0 ? 'up' : 'down'} ${String(Math.abs(percent))} %`;

/** `cost per lead: ₹120 (before: ₹90, up 33.3 %)`, one line for each number. */
function compared(now: MetaMetrics, before: MetaMetrics): string[] {
  const change = changeOf(now, before);
  return METRICS.map(
    (metric) =>
      `${LABEL[metric]}: ${valueText(metric, now[metric])} (before: ${valueText(metric, before[metric])}, ${changeText(change[metric])})`,
  );
}

type Input = Omit<ExplainMetaMetricRequest, 'currency'> & { currency?: string | undefined };

export function createMetaExplain(options: { ai: Pick<Ai, 'generateJson'>; now?: () => Date }) {
  const now = options.now ?? (() => new Date());
  const keep = createExplanations(now);

  async function factsOf(
    metric: MetaDashboardMetric,
    period: Period,
    before: Period,
    currency: string,
    totals: { now: MetaMetrics; before: MetaMetrics },
  ): Promise<string[]> {
    const [thisTime, lastTime] = await Promise.all([
      numbersByCampaign(period),
      numbersByCampaign(before),
    ]);
    const ids = new Set([...thisTime.keys(), ...lastTime.keys()]);
    const all = (await campaignsWith([...ids])).filter((row) => row.currency === currency);
    const spend = (id: string) =>
      (thisTime.get(id) ?? NOTHING).spend + (lastTime.get(id) ?? NOTHING).spend;
    const told = all.sort((a, b) => spend(b.id) - spend(a.id)).slice(0, CAMPAIGNS_TOLD);
    const { frequency, warnings } = await readFatigue(told, now());
    const lines = [
      `The period: ${dayText(period.from)} to ${dayText(period.to)}, ${String(daysOf(period))} days.`,
      `The period before, as long: ${dayText(before.from)} to ${dayText(before.to)}.`,
      `The number to explain: ${LABEL[metric]}.`,
      '',
      'All campaigns together:',
      ...compared(totals.now, totals.before),
    ];
    for (const row of told) {
      const seen = frequency.get(row.id);
      lines.push(
        '',
        `Campaign "${row.name}", now ${row.status.replaceAll('_', ' ')}${row.activatedAt === null ? '' : `, switched on ${dayText(row.activatedAt.toISOString().slice(0, 10))}`}:`,
        ...compared(
          metricsOf(thisTime.get(row.id) ?? NOTHING, currency),
          metricsOf(lastTime.get(row.id) ?? NOTHING, currency),
        ),
        ...(seen === undefined ? [] : [`seen ${String(seen)} times by one person in 7 days`]),
        ...(warnings.get(row.id) === undefined ? [] : [warnings.get(row.id)?.message ?? '']),
      );
    }
    if (all.length > told.length) {
      lines.push('', `${String(all.length - told.length)} smaller campaigns are not listed.`);
    }
    return lines;
  }

  return async (input: Input): Promise<MetaMetricExplanation> => {
    const period = { from: input.from, to: input.to };
    const previous = periodBefore(period);
    const byDay = await numbersByDay({ from: previous.from, to: period.to });
    if (input.currency === undefined && byDay.size > 1) {
      const message = 'There are numbers in more than one currency. Choose which to explain.';
      throw new ValidationError(message, {
        details: { issues: [{ path: 'currency', code: 'currency_required', message }] },
      });
    }
    const [only] = byDay.keys();
    const currency = input.currency ?? only;
    const days = currency === undefined ? undefined : byDay.get(currency);
    if (currency === undefined || days === undefined) {
      throw new ConflictError('There are no numbers in this period yet, so nothing to explain.', {
        details: { reason: 'no_numbers' },
      });
    }
    const { metric } = input;
    const answer = await keep({ metric, currency, period }, async () => {
      const facts = await factsOf(metric, period, previous, currency, {
        now: metricsOf(totalOf(days, period), currency),
        before: metricsOf(totalOf(days, previous), currency),
      });
      const text = await asked(BY_HAND, () =>
        explainNumber(options.ai, { number: LABEL[metric], facts }),
      );
      if (text === null) throw unusable(BY_HAND);
      return text;
    });
    return { metric, period, previousPeriod: previous, currency, ...answer };
  };
}
