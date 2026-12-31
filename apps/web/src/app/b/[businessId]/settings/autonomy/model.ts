/** Autonomy and limits (contracts shared/approval-policy.ts; D39): the words, and from fields to the PATCH and back. */
import type {
  ActionPolicy,
  Autonomy,
  AutonomyLevelName,
  AutonomyLimits,
  Money,
  PolicyOutcome,
  UpdateAutonomyRequest,
} from '@marketing-os/contracts';
import { formatMoney, formatNumber, moneyToInputText, parseMoneyInput } from '@/lib/format';

export const LEVELS: Record<AutonomyLevelName, { label: string; what: string; example: string }> = {
  manual: {
    label: 'Manual',
    what: 'AI only prepares drafts. Everything else it wants to do waits for an Owner or Admin.',
    example:
      'Example: AI drafts a reply to a new lead, and nothing is sent until someone approves it.',
  },
  assist: {
    label: 'Assist',
    what: 'AI does everyday work and asks before anything that spends money, reaches many people or changes what is live.',
    example:
      'Example: AI answers a new lead with a template you approved, and asks before it raises an ad budget.',
  },
  autopilot: {
    label: 'Autopilot',
    what: 'AI also does the bigger things by itself, but only inside the limits below. Outside them it asks.',
    example:
      'Example: AI raises an ad budget a little when results are good. It never publishes a website and never touches a connected account by itself.',
  },
};

/** The defaults a new business has, in words for the hints. */
export const DEFAULT_PERCENT = 20;
export const DEFAULT_EXPIRY_HOURS = 72;
const EXPIRY_MAX = 720;
const PEOPLE_MAX = 1_000_000;

export type Values = {
  level: AutonomyLevelName;
  percent: string;
  amount: string;
  spend: string;
  people: string;
  live: boolean;
  expiry: string;
};
export type Errors = Partial<Record<'percent' | 'amount' | 'spend' | 'people' | 'expiry', string>>;

/** Nothing and 0 are the same for Autopilot; the fields show 0, as the plan says "starts at zero". */
export const valuesOf = (saved: Autonomy): Values => {
  const { limits } = saved;
  return {
    level: saved.autonomyLevel,
    percent: String(limits.budgetChangePercentPerDay),
    amount: limits.budgetChangePerDay === null ? '' : moneyToInputText(limits.budgetChangePerDay),
    spend: limits.autopilotSpend === null ? '0' : moneyToInputText(limits.autopilotSpend),
    people: String(limits.autopilotPeople ?? 0),
    live: limits.autopilotLiveChanges,
    expiry: saved.approvalExpiryHours === null ? '' : String(saved.approvalExpiryHours),
  };
};

function whole(text: string, max: number): number | null {
  const cleaned = text.replace(/[\s,]/g, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return value <= max ? value : null;
}

const sameMoney = (a: Money | null, b: Money | null) =>
  a?.amountMinor === b?.amountMinor && a?.currency === b?.currency;

/** Only what changed (the PATCH needs at least one), or the field errors. */
export function changesOf(
  saved: Autonomy,
  values: Values,
  currency: string,
): { body: UpdateAutonomyRequest; errors: Errors } {
  const errors: Errors = {};
  const limits: Partial<AutonomyLimits> = {};
  const now = saved.limits;

  const percentText = values.percent.trim();
  const percent = /^\d+(\.\d+)?$/.test(percentText) ? Number(percentText) : null;
  if (percent === null || percent > 100) errors.percent = 'Enter a number from 0 to 100.';
  else if (percent !== now.budgetChangePercentPerDay) limits.budgetChangePercentPerDay = percent;

  const money = (text: string, was: Money | null): Money | null | undefined => {
    const parsed = parseMoneyInput(text, was?.currency ?? currency);
    if (!parsed.ok) return parsed.reason === 'empty' ? null : undefined;
    return { amountMinor: parsed.amountMinor, currency: was?.currency ?? currency };
  };
  const amount = money(values.amount, now.budgetChangePerDay);
  if (amount === undefined) errors.amount = 'Enter an amount, for example 2000.';
  // Without an amount only the percentage counts, which allows more, not less: never read a 0 as that.
  else if (amount?.amountMinor === 0) {
    errors.amount = 'To allow no change without approval, set the percentage to 0.';
  } else if (!sameMoney(amount, now.budgetChangePerDay)) limits.budgetChangePerDay = amount;

  const typedSpend = money(values.spend, now.autopilotSpend);
  if (typedSpend === undefined) errors.spend = 'Enter an amount, or 0 for nothing.';
  else {
    const spend = typedSpend?.amountMinor === 0 ? null : typedSpend;
    if (!sameMoney(spend, now.autopilotSpend)) limits.autopilotSpend = spend;
  }

  const typedPeople = values.people.trim() === '' ? 0 : whole(values.people, PEOPLE_MAX);
  if (typedPeople === null)
    errors.people = 'Enter a whole number up to 1,000,000, or 0 for nobody.';
  else {
    const people = typedPeople === 0 ? null : typedPeople;
    if (people !== now.autopilotPeople) limits.autopilotPeople = people;
  }
  if (values.live !== now.autopilotLiveChanges) limits.autopilotLiveChanges = values.live;

  const body: UpdateAutonomyRequest = {};
  if (values.level !== saved.autonomyLevel) body.autonomyLevel = values.level;
  if (Object.keys(limits).length > 0) body.limits = limits;

  const expiry = values.expiry.trim() === '' ? null : whole(values.expiry, EXPIRY_MAX);
  if (expiry === 0 || (expiry === null && values.expiry.trim() !== '')) {
    errors.expiry = `Enter whole hours from 1 to ${String(EXPIRY_MAX)}, or leave it empty.`;
  } else if (expiry !== saved.approvalExpiryHours) body.approvalExpiryHours = expiry;
  return { body, errors };
}

/** What Autopilot may do with these limits, in sentences for the confirm step. */
export function autopilotSummary(limits: AutonomyLimits, locale: string): string[] {
  const { autopilotSpend, autopilotPeople, autopilotLiveChanges } = limits;
  return [
    autopilotSpend === null
      ? 'Spend: nothing without approval.'
      : `Spend: up to ${formatMoney(autopilotSpend, locale)} a month with one action.`,
    autopilotPeople === null
      ? 'Messages: to nobody without approval.'
      : `Messages: to up to ${formatNumber(autopilotPeople, locale)} people with one action.`,
    autopilotLiveChanges
      ? 'Live ads, automations and posts: AI may change them, within the limits.'
      : 'Live ads, automations and posts: AI asks before it changes them.',
  ];
}

export const OUTCOMES: Record<PolicyOutcome, string> = {
  runs: 'Does it',
  confirm: 'Does it after a check',
  within_limits: 'Within limits, else asks',
  approval: 'Asks for approval',
  never: 'Not allowed',
};

export const GROUPS: Record<ActionPolicy['group'], string> = {
  ads: 'Ads',
  broadcasts: 'Broadcasts',
  website: 'Website',
  content: 'Posts and blogs',
  automations: 'Automations and leads',
  accounts: 'Connected accounts',
  data: 'Business and customer data',
  everyday: 'Everyday work',
};
