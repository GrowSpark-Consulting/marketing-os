/**
 * The copies of "Explain" answers (D31, D46), for the Meta Ads and the main dashboard: the same question costs credits once in
 * 24 hours, also when it is asked twice at the same moment (a double click).
 */
import { getContext } from '@marketing-os/core';
import { dateOf } from './meta/ad-metrics.js';
import type { Period } from './meta/meta-dashboard.js';

const KEPT_MS = 24 * 60 * 60 * 1000;

export interface ExplanationKey {
  /** At most 40 characters. The main dashboard's start with `main.`. */
  metric: string;
  currency: string;
  period: Period;
}
export interface Explained {
  explanation: string;
  nextSteps: string[];
  explainedAt: string;
  cached: boolean;
  credits: number;
}
type Answer = Pick<Explained, 'explanation' | 'nextSteps' | 'credits'>;

export function createExplanations(now: () => Date) {
  const underWay = new Map<string, Promise<Explained>>();

  async function read(
    { metric, currency, period }: ExplanationKey,
    ask: () => Promise<Answer>,
  ): Promise<Explained> {
    const ctx = getContext();
    const { db } = ctx;
    const at = now();
    const key = {
      businessId: ctx.requireBusinessId(),
      metric,
      currency,
      periodFrom: dateOf(period.from),
      periodTo: dateOf(period.to),
    };
    const old = new Date(at.getTime() - KEPT_MS);
    const kept = await db.metaMetricExplanation.findFirst({
      where: { ...key, explainedAt: { gt: old } },
    });
    if (kept !== null) {
      const { explanation, nextSteps, explainedAt } = kept;
      return {
        explanation,
        nextSteps,
        explainedAt: explainedAt.toISOString(),
        cached: true,
        credits: 0,
      };
    }
    const { explanation, nextSteps, credits } = await ask();
    const data = { explanation, nextSteps, explainedAt: at };
    await db.metaMetricExplanation.upsert({
      where: { businessId_metric_currency_periodFrom_periodTo: key },
      create: { ...key, ...data },
      update: data,
    });
    await db.metaMetricExplanation.deleteMany({ where: { explainedAt: { lte: old } } });
    return { ...data, explainedAt: at.toISOString(), cached: false, credits };
  }

  /** The copy of the last 24 hours, or what `ask` answers. */
  return async (key: ExplanationKey, ask: () => Promise<Answer>): Promise<Explained> => {
    const { metric, currency, period } = key;
    const id = [getContext().requireBusinessId(), metric, period.from, period.to, currency].join(
      '|',
    );
    const running = underWay.get(id);
    if (running !== undefined) return { ...(await running), cached: true, credits: 0 };
    const work = read(key, ask).finally(() => underWay.delete(id));
    underWay.set(id, work);
    return work;
  };
}
