/**
 * "Explain" on a number of the Meta Ads dashboard (Week 3 plan day 21; V1 plan 3.9; D31). The question and
 * the check of the answer are in packages/ai (dashboard-explain.ts); here: what the AI may know, and the
 * copy that is kept so the same question costs credits once in 24 hours.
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
import { ConflictError, getContext, ValidationError } from '@marketing-os/core';
import { moneyText } from '../ad-spend.js';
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

const KEPT_MS = 24 * 60 * 60 * 1000;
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

const dayText = (day: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(dateOf(day));

function valueText(metric: MetaDashboardMetric, value: Money | number | null): string {
  if (value === null) return 'none';
  if (typeof value !== 'number') return moneyText(value);
  const text = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(value);
  return metric === 'ctr' ? `${text} %` : text;
}

const changeText = (percent: number | null) =>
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
  /** Asked twice at the same moment (a double click): one question to the AI. */
  const underWay = new Map<string, Promise<MetaMetricExplanation>>();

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

  async function explain(
    { metric }: Input,
    period: Period,
    currency: string,
    totals: { now: MetaMetrics; before: MetaMetrics },
  ): Promise<MetaMetricExplanation> {
    const ctx = getContext();
    const { db } = ctx;
    const businessId = ctx.requireBusinessId();
    const at = now();
    const previousPeriod = periodBefore(period);
    const key = {
      businessId,
      metric,
      currency,
      periodFrom: dateOf(period.from),
      periodTo: dateOf(period.to),
    };
    const old = new Date(at.getTime() - KEPT_MS);
    const kept = await db.metaMetricExplanation.findFirst({
      where: { ...key, explainedAt: { gt: old } },
    });
    const view = { metric, period, previousPeriod, currency };
    if (kept !== null) {
      return {
        ...view,
        explanation: kept.explanation,
        nextSteps: kept.nextSteps,
        explainedAt: kept.explainedAt.toISOString(),
        cached: true,
        credits: 0,
      };
    }
    const facts = await factsOf(metric, period, previousPeriod, currency, totals);
    const answer = await asked(BY_HAND, () =>
      explainNumber(options.ai, { number: LABEL[metric], facts }),
    );
    if (answer === null) throw unusable(BY_HAND);
    const { explanation, nextSteps, credits } = answer;
    const data = { explanation, nextSteps, explainedAt: at };
    await db.metaMetricExplanation.upsert({
      where: { businessId_metric_currency_periodFrom_periodTo: key },
      create: { ...key, ...data },
      update: data,
    });
    await db.metaMetricExplanation.deleteMany({ where: { explainedAt: { lte: old } } });
    return { ...view, ...data, explainedAt: at.toISOString(), cached: false, credits };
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
    const key = [getContext().requireBusinessId(), input.metric, period.from, period.to, currency];
    const running = underWay.get(key.join('|'));
    if (running !== undefined) return { ...(await running), cached: true, credits: 0 };
    const work = explain(input, period, currency, {
      now: metricsOf(totalOf(days, period), currency),
      before: metricsOf(totalOf(days, previous), currency),
    }).finally(() => underWay.delete(key.join('|')));
    underWay.set(key.join('|'), work);
    return work;
  };
}
