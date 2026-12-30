/**
 * The main dashboard's next steps (V1 plan 3.5; Week 8; D46): fixed rules over the business's own rows. No AI, no credits, no
 * call to Meta. Each says who can do it and links to where. They are worked out on every read, so a step goes away by itself
 * when it is done.
 */
import {
  changePercent,
  MAIN_DASHBOARD_LIMITS,
  type AiAllowanceLevel,
  type Money,
  type SmartStep,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import { z } from 'zod';
import { moneyText } from './ad-spend.js';
import { readMonthlyLimit } from './ad-guardrails.js';
import { dayIn, daysBefore } from './meta/ad-metrics.js';
import { numbersByDay, periodBefore, totalOf } from './meta/meta-dashboard.js';
import { appPath } from './notifications.js';
import { readSetting } from './settings.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export const SMART_STEPS_SETTING = 'dashboard.smart_steps';
export const smartStepsSchema = z.object({
  /** A lead that is still New for longer than this is waiting. */
  leadWaitingHours: z.int().min(1).max(720),
  /** The cost per lead of the last 7 full days against the 7 before. */
  costPerLeadUpPercent: z.number().positive().max(1000),
  /** Fewer leads in one of the two weeks say nothing about the cost. */
  costPerLeadMinLeads: z.int().min(1).max(1000),
});
export const DEFAULT_SMART_STEPS: z.infer<typeof smartStepsSchema> = {
  leadWaitingHours: 24,
  costPerLeadUpPercent: 25,
  costPerLeadMinLeads: 5,
};
/** Older ones are history, not today's work. */
const LOOK_BACK_DAYS = 30;

const many = (n: number, one: string, more: string) => `${String(n)} ${n === 1 ? one : more}`;
/** Without a path of the web app in front; readSmartSteps adds the business. */
type Step = SmartStep | null;

export async function readSmartSteps(
  now: Date,
  ai: { level: AiAllowanceLevel; percentUsed: number },
): Promise<SmartStep[]> {
  const rule = (await readSetting(SMART_STEPS_SETTING, smartStepsSchema)) ?? DEFAULT_SMART_STEPS;
  const [waiting, lost, stopped, dearer, noLimits, noValue] = await Promise.all([
    leadsWaiting(now, rule.leadWaitingHours),
    reconnectFacebook(),
    adsNeedAttention(),
    costPerLeadUp(now, rule),
    limits(),
    customersWithoutValue(now),
  ]);
  // Most urgent first.
  const steps = [waiting, lost, stopped, dearer, allowanceLow(ai), ...noLimits, noValue];
  const businessId = getContext().requireBusinessId();
  return steps
    .filter((step): step is SmartStep => step !== null)
    .slice(0, MAIN_DASHBOARD_LIMITS.nextStepsMax)
    .map((step) => ({ ...step, link: appPath(businessId, step.link) }));
}

async function leadsWaiting(now: Date, hours: number): Promise<Step> {
  const waiting = await getContext().db.contact.findMany({
    where: {
      leadStatus: 'new',
      deletedAt: null,
      eraseRequestedAt: null,
      lastTouch: {
        source: { not: 'import' },
        occurredAt: {
          gte: new Date(now.getTime() - LOOK_BACK_DAYS * DAY_MS),
          lte: new Date(now.getTime() - hours * HOUR_MS),
        },
      },
    },
    select: { id: true },
    take: 100,
  });
  const [first] = waiting;
  if (first === undefined) return null;
  const n = waiting.length;
  const number = n === 100 ? '100 or more leads are' : many(n, 'lead is', 'leads are');
  return {
    kind: 'leads_waiting',
    title: `${number} still New after more than ${many(hours, 'hour', 'hours')}`,
    detail: 'Call or message them today, then change their status to Contacted.',
    link: n === 1 ? `/contacts/${first.id}` : '/contacts?leadStatus=new',
    linkLabel: n === 1 ? 'Open the lead' : 'See new leads',
    permission: 'drafts.write',
  };
}

async function reconnectFacebook(): Promise<Step> {
  const lost = await getContext().db.connectedAccount.findFirst({
    where: { provider: 'meta', status: 'needs_reconnect' },
    select: { id: true },
  });
  if (lost === null) return null;
  return {
    kind: 'reconnect_facebook',
    title: 'Connect Facebook again',
    detail: 'Facebook no longer accepts the connection, so new leads and numbers do not come in.',
    link: '/settings/connections',
    linkLabel: 'Connect again',
    permission: 'business.owner',
  };
}

async function adsNeedAttention(): Promise<Step> {
  const stopped = await getContext().db.campaign.findMany({
    where: {
      OR: [
        { status: { in: ['failed', 'needs_payment_method', 'blocked'] } },
        { status: 'active', deliveryStatus: 'DISAPPROVED' },
      ],
    },
    select: { id: true, name: true },
    orderBy: { id: 'desc' },
    take: 20,
  });
  const [first] = stopped;
  if (first === undefined) return null;
  const one = stopped.length === 1;
  return {
    kind: 'ads_need_attention',
    title: one
      ? `“${first.name}” needs your attention`
      : `${String(stopped.length)} campaigns need your attention`,
    detail: one
      ? 'It stopped or was rejected. Its page says why and what to do.'
      : 'They stopped or were rejected. The page of each says why and what to do.',
    link: one ? `/ads/campaigns/${first.id}` : '/ads/campaigns',
    linkLabel: one ? 'Open the campaign' : 'See campaigns',
    permission: 'drafts.write',
  };
}

async function costPerLeadUp(now: Date, rule: z.infer<typeof smartStepsSchema>): Promise<Step> {
  const business = await getContext().db.business.findFirst({ select: { timezone: true } });
  // Today is not over: its spend comes before its leads.
  const to = daysBefore(dayIn(now, business?.timezone ?? 'Asia/Kolkata'), 1);
  const week = { from: daysBefore(to, 6), to };
  const before = periodBefore(week);
  const byCurrency = await numbersByDay({ from: before.from, to });
  let worst: { up: number; now: Money; before: Money } | null = null;
  for (const [currency, days] of byCurrency) {
    const [a, b] = [totalOf(days, week), totalOf(days, before)];
    if (Math.min(a.leads, b.leads) < rule.costPerLeadMinLeads) continue;
    const up = changePercent(a.spend / a.leads, b.spend / b.leads);
    if (up === null || up < rule.costPerLeadUpPercent || up <= (worst?.up ?? 0)) continue;
    const money = (value: number): Money => ({ amountMinor: Math.round(value), currency });
    worst = { up, now: money(a.spend / a.leads), before: money(b.spend / b.leads) };
  }
  if (worst === null) return null;
  return {
    kind: 'cost_per_lead_up',
    title: `Cost per lead is up ${String(Math.round(worst.up))}% this week`,
    detail: `A lead cost ${moneyText(worst.now)} in the last 7 days and ${moneyText(worst.before)} the week before.`,
    link: '/ads/dashboard',
    linkLabel: 'See Meta Ads',
    permission: 'business.read',
  };
}

function allowanceLow({
  level,
  percentUsed,
}: {
  level: AiAllowanceLevel;
  percentUsed: number;
}): Step {
  if (level === 'ok') return null;
  return {
    kind: 'ai_allowance_low',
    title:
      level === 'reached'
        ? 'This month’s AI credits are used up'
        : `${String(Math.floor(percentUsed))}% of this month’s AI credits are used`,
    detail:
      level === 'reached'
        ? 'Large AI tasks wait until next month. Everything else keeps working.'
        : 'At 100%, large AI tasks wait until next month.',
    link: '#ai-usage',
    linkLabel: 'See what used them',
    permission: 'business.read',
  };
}

/** The two limits of the ad accounts the business chose: ours, which pauses the ads, and Meta's own as a backstop. */
async function limits(): Promise<Step[]> {
  const accounts = await getContext().db.connectedAsset.findMany({
    where: {
      kind: 'ad_account',
      selected: true,
      connection: { status: { in: ['active', 'expiring'] } },
    },
    select: { externalId: true, name: true, spendCapMinor: true },
    orderBy: { name: 'asc' },
  });
  const stored = await Promise.all(accounts.map((a) => readMonthlyLimit(a.externalId)));
  const open = accounts.filter((_, i) => stored[i] === null);
  const noCap = accounts.filter((a) => a.spendCapMinor === null || a.spendCapMinor === 0n);
  const which = (rows: typeof accounts) =>
    rows.length === 1 ? `“${rows[0]?.name ?? ''}”` : `${String(rows.length)} ad accounts`;
  return [
    open.length === 0
      ? null
      : {
          kind: 'no_monthly_limit',
          title: 'Set a monthly limit for your ads',
          detail: `${which(open)} can spend without a limit. We warn you before the limit and pause the ads at it.`,
          link: '/settings/connections',
          linkLabel: 'Set a limit',
          permission: 'business.settings',
        },
    noCap.length === 0
      ? null
      : {
          kind: 'no_meta_spending_limit',
          title: 'No spending limit set in Meta',
          detail: `Set one for ${which(noCap)} in Meta’s billing settings, as a second safety net.`,
          link: '/settings/connections',
          linkLabel: 'See the ad account',
          permission: 'business.owner',
        },
  ];
}

async function customersWithoutValue(now: Date): Promise<Step> {
  const n = await getContext().db.contact.count({
    where: {
      leadStatus: 'customer',
      customerSince: { gte: new Date(now.getTime() - LOOK_BACK_DAYS * DAY_MS) },
      customerValueMinor: null,
      source: { not: 'import' },
      deletedAt: null,
      eraseRequestedAt: null,
    },
  });
  if (n === 0) return null;
  return {
    kind: 'customers_without_value',
    title: `Add what ${many(n, 'new customer', 'new customers')} paid`,
    detail: 'Then you see which ads and pages bring in money, not only leads.',
    link: '/contacts?leadStatus=customer',
    linkLabel: 'See customers',
    permission: 'drafts.write',
  };
}
