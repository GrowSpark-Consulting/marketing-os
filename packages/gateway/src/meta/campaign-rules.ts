/**
 * The rules a campaign draft is checked against (Week 3 plan day 17; V1 plan 3.1, 9.7; D26, D27). Pure
 * functions: the data of a step and the facts of the moment in, issues and warnings out. No database
 * and no Meta here (campaign-drafts.ts collects the facts).
 *
 * Meta's rules were read in its docs on 27 Dec 2026 (Marketing API v27.0): "Basic Targeting" (ages,
 * radius), "Special Ad Categories" and "Budgets". The messages are ours, in plain words.
 */
import {
  CAMPAIGN_DRAFT_LIMITS,
  type AdSetStepData,
  type CampaignGoal,
  type CampaignStepData,
  type CampaignStepIssue,
  type CampaignStepStatus,
  type CampaignStepWarning,
  type DraftLocation,
  type Money,
  type SpecialAdCategory,
  type TargetingRules,
} from '@marketing-os/contracts';
import type { MinimumBudget } from '@marketing-os/connector-meta';
import { zonedInstant, zonedParts } from '@marketing-os/core';

/** Step 2 as stored: the UTC moments are worked out when it is shown. */
export type StoredAdSetData = Omit<AdSetStepData, 'startsAtUtc' | 'endsAtUtc'>;

export interface DraftFacts {
  now: Date;
  /** The ad account's. */
  timezone: string;
  currency: string;
  goals: ReadonlySet<CampaignGoal>;
  /** Meta's minimum daily budgets in the ad account's currency; null: not known now. */
  minimum: Pick<MinimumBudget, 'impressionsMinor' | 'highFrequencyMinor'> | null;
  /** The business's monthly ad spend cap (D27); null: not set. */
  monthlyCap: Money | null;
  /** The accepted address in the Business Brain; null: none. */
  businessAddress: string | null;
}

export type StepCheck = {
  status: CampaignStepStatus;
  issues: CampaignStepIssue[];
  warnings: CampaignStepWarning[];
};

const DAY_MS = 86_400_000;
const LIMITS = CAMPAIGN_DRAFT_LIMITS;

/** Meta: at least 25 km around a place in the US and Canada, 15 km in Europe. Elsewhere it names no
 * number: we keep the stricter one (D26). */
export const SPECIAL_CATEGORY_MIN_RADIUS_KM = 25;
export const SPECIAL_CATEGORY_MIN_RADIUS_EUROPE_KM = 15;

const EU: ReadonlySet<string> = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '),
);
/** The EU, the EEA, the United Kingdom and Switzerland. */
const EUROPE: ReadonlySet<string> = new Set([...EU, 'IS', 'LI', 'NO', 'GB', 'CH']);

/** Housing, employment and financial ads: Meta fixes who can be chosen. */
const RESTRICTED: ReadonlySet<SpecialAdCategory> = new Set([
  'housing',
  'employment',
  'financial_products_services',
]);

const isRestricted = (campaign: CampaignStepData) =>
  (campaign.specialAdCategories ?? []).some((category) => RESTRICTED.has(category));

/** What step 2 may contain, from step 1's declaration. */
export function targetingRulesOf(campaign: CampaignStepData): TargetingRules {
  const restricted = isRestricted(campaign);
  return {
    ageLocked: restricted,
    genderLocked: restricted,
    interestsAllowed: !restricted,
    savedAudiencesAllowed: !restricted,
    zipsAllowed: !restricted,
    minRadiusKm: restricted ? SPECIAL_CATEGORY_MIN_RADIUS_KM : null,
    minRadiusKmEurope: restricted ? SPECIAL_CATEGORY_MIN_RADIUS_EUROPE_KM : null,
  };
}

export const EMPTY_CAMPAIGN_STEP: CampaignStepData = Object.freeze({
  name: null,
  goal: null,
  specialAdCategories: null,
  budgetType: null,
  budgetLevel: 'campaign',
});

export const EMPTY_AD_SET_STEP: Readonly<StoredAdSetData> = Object.freeze<StoredAdSetData>({
  locations: [],
  ageMin: LIMITS.ageMin,
  ageMax: LIMITS.ageMax,
  gender: 'all',
  interests: [],
  savedAudience: null,
  placements: { mode: 'automatic' },
  budget: null,
  startsAt: null,
  endsAt: null,
});

function result(issues: CampaignStepIssue[], warnings: CampaignStepWarning[]): StepCheck {
  const status =
    issues.length === 0
      ? 'valid'
      : issues.every((issue) => issue.code === 'required')
        ? 'incomplete'
        : 'invalid';
  return { status, issues, warnings };
}

export const NOT_STARTED: StepCheck = Object.freeze({
  status: 'not_started',
  issues: [],
  warnings: [],
});

/** `₹500` in plain text, for messages. */
export function moneyText(money: Money): string {
  const format = (options: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat('en-IN', { style: 'currency', currency: money.currency, ...options });
  const digits = format({}).resolvedOptions().maximumFractionDigits ?? 2;
  const major = money.amountMinor / 10 ** digits;
  return format(Number.isInteger(major) ? { minimumFractionDigits: 0 } : {}).format(major);
}

// ---- Step 1 --------------------------------------------------------------------------------------------

export function checkCampaignStep(
  data: CampaignStepData,
  facts: Pick<DraftFacts, 'goals'>,
): StepCheck {
  const issues: CampaignStepIssue[] = [];
  const required = (path: string, message: string) =>
    issues.push({ path, code: 'required', message });
  if (data.name === null) required('name', 'Give the campaign a name.');
  if (data.goal === null) required('goal', 'Choose a goal.');
  else if (!facts.goals.has(data.goal)) {
    issues.push({
      path: 'goal',
      code: 'goal_not_available',
      message: 'This goal is not available yet. Choose another one.',
    });
  }
  if (data.specialAdCategories === null) {
    required(
      'specialAdCategories',
      'Say whether the ad is about housing, jobs, credit or money, or social issues. Facebook requires an answer.',
    );
  }
  if (data.budgetType === null) required('budgetType', 'Choose a daily or a total budget.');
  return result(issues, []);
}

// ---- Step 2 --------------------------------------------------------------------------------------------

const AUDIENCE_FIELDS = ['locations', 'ageMin', 'ageMax', 'gender', 'interests', 'savedAudience'];

/** True when nothing is wrong with who would see the ad (the estimate needs only this). */
export function audienceIsReady(check: StepCheck): boolean {
  return (
    check.status !== 'not_started' &&
    check.issues.every((issue) => !AUDIENCE_FIELDS.includes(issue.path.split('.')[0] ?? ''))
  );
}

function checkLocation(
  location: DraftLocation,
  index: number,
  campaign: CampaignStepData,
  facts: DraftFacts,
): CampaignStepIssue[] {
  const path = `locations.${String(index)}`;
  const issues: CampaignStepIssue[] = [];
  const { type, radiusKm, countryCode } = location;
  if (type === 'business_address' && facts.businessAddress === null) {
    issues.push({
      path,
      code: 'business_address_missing',
      message: 'Add your address to the Business Brain first, or choose another location.',
    });
  }
  const restricted = isRestricted(campaign);
  if (type === 'zip' && restricted) {
    issues.push({
      path,
      code: 'special_category_zip',
      message:
        'Facebook does not allow postcodes for this special ad category. Choose a city or a state.',
    });
  }
  if (type === 'city' || type === 'business_address') {
    const lowest = type === 'city' ? LIMITS.cityRadiusMinKm : LIMITS.addressRadiusMinKm;
    const lowestSpecial =
      countryCode !== null && EUROPE.has(countryCode)
        ? SPECIAL_CATEGORY_MIN_RADIUS_EUROPE_KM
        : SPECIAL_CATEGORY_MIN_RADIUS_KM;
    if (radiusKm !== null && (radiusKm < lowest || radiusKm > LIMITS.radiusMaxKm)) {
      issues.push({
        path: `${path}.radiusKm`,
        code: 'radius_out_of_range',
        message: `Choose a distance from ${String(lowest)} to ${String(LIMITS.radiusMaxKm)} km.`,
      });
    } else if (restricted && (radiusKm === null || radiusKm < lowestSpecial)) {
      issues.push({
        path: `${path}.radiusKm`,
        code: 'special_category_radius',
        message: `For this special ad category, choose at least ${String(lowestSpecial)} km around the place.`,
      });
    }
  }
  if (
    (campaign.specialAdCategories ?? []).includes('issues_elections_politics') &&
    countryCode !== null &&
    EU.has(countryCode)
  ) {
    issues.push({
      path,
      code: 'special_category_not_allowed_in_eu',
      message:
        'Facebook does not allow ads about social issues, elections or politics in the European Union.',
    });
  }
  return issues;
}

function checkAudience(
  data: StoredAdSetData,
  campaign: CampaignStepData,
  facts: DraftFacts,
): CampaignStepIssue[] {
  const issues: CampaignStepIssue[] = [];
  const add = (path: string, code: CampaignStepIssue['code'], message: string) =>
    issues.push({ path, code, message });

  const allAges = data.ageMin === LIMITS.ageMin && data.ageMax === LIMITS.ageMax;
  const outOfRange = (age: number) => age < LIMITS.ageMin || age > LIMITS.ageMax;
  const ageRange = `Choose an age from ${String(LIMITS.ageMin)} to ${String(LIMITS.ageMax)}.`;
  if (outOfRange(data.ageMin)) add('ageMin', 'age_out_of_range', ageRange);
  if (outOfRange(data.ageMax)) add('ageMax', 'age_out_of_range', ageRange);
  if (data.ageMin > data.ageMax) {
    add('ageMax', 'age_order', 'The oldest age must not be lower than the youngest.');
  }

  if (data.savedAudience !== null) {
    const own =
      data.locations.length > 0 || data.interests.length > 0 || data.gender !== 'all' || !allAges;
    if (own) {
      add(
        'savedAudience',
        'saved_audience_with_targeting',
        'A saved audience brings its own locations, ages, gender and interests. Clear those, or remove the saved audience.',
      );
    }
  } else if (data.locations.length === 0) {
    add('locations', 'required', 'Choose at least one location.');
  }
  data.locations.forEach((location, i) => {
    issues.push(...checkLocation(location, i, campaign, facts));
  });

  if (isRestricted(campaign)) {
    if (!allAges) {
      add(
        data.ageMin === LIMITS.ageMin ? 'ageMax' : 'ageMin',
        'special_category_age',
        `For this special ad category Facebook only allows all ages, ${String(LIMITS.ageMin)} to ${String(LIMITS.ageMax)}+.`,
      );
    }
    if (data.gender !== 'all') {
      add(
        'gender',
        'special_category_gender',
        'For this special ad category Facebook does not allow choosing a gender.',
      );
    }
    if (data.interests.length > 0) {
      add(
        'interests',
        'special_category_interests',
        'For this special ad category interests cannot be used. Remove them.',
      );
    }
    if (data.savedAudience !== null) {
      add(
        'savedAudience',
        'special_category_saved_audience',
        'For this special ad category saved audiences cannot be used. Choose locations instead.',
      );
    }
  }
  return issues;
}

/** The two moments in UTC. `start` null: as soon as the campaign is published. */
export function scheduleOf(
  data: Pick<StoredAdSetData, 'startsAt' | 'endsAt'>,
  timezone: string,
): { start: Date | null; end: Date | null } {
  return {
    start: data.startsAt === null ? null : zonedInstant(data.startsAt, timezone),
    end: data.endsAt === null ? null : zonedInstant(data.endsAt, timezone),
  };
}

/**
 * The most the budget could spend in one calendar month of the ad account's timezone (D27): a daily
 * budget × the most days it runs in one month (31 without an end), a lifetime budget shared evenly over
 * its days. Both days at the ends count as whole days.
 */
export function mostSpentInAMonth(
  amountMinor: number,
  type: 'daily' | 'lifetime',
  start: Date,
  end: Date | null,
  timezone: string,
): number {
  if (end === null) return type === 'daily' ? amountMinor * 31 : amountMinor;
  const dayNumber = (instant: Date) => {
    const p = zonedParts(instant.getTime(), timezone);
    return Date.UTC(p.year, p.month - 1, p.day) / DAY_MS;
  };
  const first = dayNumber(start);
  // The last day with a moment of the run in it: an end at midnight is still the day before.
  const last = Math.max(first, dayNumber(new Date(end.getTime() - 1)));
  let most = 0;
  let from = first;
  // Three months are enough: any two full months in a row include one of 31 days.
  for (let i = 0; i < 4 && from <= last; i += 1) {
    const day = new Date(from * DAY_MS);
    const next = Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1) / DAY_MS;
    most = Math.max(most, Math.min(last + 1, next) - from);
    from = next;
  }
  return type === 'daily'
    ? amountMinor * most
    : Math.ceil((amountMinor * most) / (last - first + 1));
}

function checkSchedule(
  data: StoredAdSetData,
  campaign: CampaignStepData,
  facts: DraftFacts,
): CampaignStepIssue[] {
  const issues: CampaignStepIssue[] = [];
  const { start, end } = scheduleOf(data, facts.timezone);
  // The start is given to the minute: this minute is not the past.
  const thisMinute = Math.floor(facts.now.getTime() / 60_000) * 60_000;
  if (start !== null && start.getTime() < thisMinute) {
    issues.push({
      path: 'startsAt',
      code: 'start_in_past',
      message: 'The start is in the past. Choose a later time, or leave it empty to start at once.',
    });
  }
  if (end === null) {
    if (campaign.budgetType === 'lifetime') {
      issues.push({
        path: 'endsAt',
        code: 'end_required',
        message: 'A total budget needs an end date.',
      });
    }
    return issues;
  }
  const runs = end.getTime() - Math.max(start?.getTime() ?? 0, start === null ? thisMinute : 0);
  if (runs <= 0) {
    issues.push({
      path: 'endsAt',
      code: 'end_before_start',
      message: start === null ? 'The end is in the past.' : 'The end must be after the start.',
    });
  } else if (campaign.budgetType === 'daily' && runs <= DAY_MS) {
    issues.push({
      path: 'endsAt',
      code: 'run_too_short',
      message:
        'With a daily budget the campaign must run for more than 24 hours. Choose a later end or a total budget.',
    });
  }
  return issues;
}

function checkBudget(
  data: StoredAdSetData,
  campaign: CampaignStepData,
  facts: DraftFacts,
): Pick<StepCheck, 'issues' | 'warnings'> {
  const issues: CampaignStepIssue[] = [];
  const warnings: CampaignStepWarning[] = [];
  const { budget } = data;
  const path = 'budget';
  if (budget === null) {
    return { issues: [{ path, code: 'required', message: 'Set a budget.' }], warnings };
  }
  if (budget.currency !== facts.currency) {
    issues.push({
      path,
      code: 'budget_currency',
      message: `Give the budget in ${facts.currency}, the currency of your ad account.`,
    });
    return { issues, warnings };
  }
  const amount = budget.amountMinor;
  const daily = campaign.budgetType !== 'lifetime';
  const { start, end } = scheduleOf(data, facts.timezone);
  const from = start ?? facts.now;
  const runs = end === null ? null : end.getTime() - from.getTime();

  // Meta's minimum is per day. A total budget is compared as a whole, and per day for the warning.
  if (facts.minimum === null) {
    warnings.push({
      path,
      code: 'minimum_budget_unknown',
      message: 'We could not check Facebook’s minimum budget just now. We will check it again.',
    });
  }
  const minimum = facts.minimum?.impressionsMinor ?? 0;
  if (amount === 0 || amount < minimum) {
    const least = moneyText({ amountMinor: Math.max(minimum, 1), currency: facts.currency });
    issues.push({
      path,
      code: 'budget_below_minimum',
      message:
        minimum === 0
          ? 'Set a budget above zero.'
          : `Facebook needs at least ${least} a day for this ad account.`,
    });
  } else if (facts.minimum !== null) {
    const days = daily || runs === null || runs <= 0 ? 1 : Math.max(1, Math.ceil(runs / DAY_MS));
    if (amount / days < facts.minimum.highFrequencyMinor) {
      const advised = moneyText({
        amountMinor: facts.minimum.highFrequencyMinor,
        currency: facts.currency,
      });
      warnings.push({
        path,
        code: 'budget_may_be_too_low',
        message: `Facebook may ask for more: for some goals it needs about ${advised} a day.`,
      });
    }
  }

  const cap = facts.monthlyCap;
  if (cap === null) {
    warnings.push({
      path,
      code: 'monthly_cap_not_set',
      message: 'Set a monthly ad spend limit before you publish your first campaign.',
    });
  } else if (cap.currency !== facts.currency) {
    warnings.push({
      path,
      code: 'monthly_cap_other_currency',
      message: `Your monthly ad spend limit is in ${cap.currency}, but the ad account uses ${facts.currency}, so we could not compare them.`,
    });
  } else if (campaign.budgetType !== null && (runs === null || runs > 0)) {
    const most = mostSpentInAMonth(amount, campaign.budgetType, from, end, facts.timezone);
    if (most > cap.amountMinor) {
      issues.push({
        path,
        code: 'budget_over_monthly_cap',
        message: `This could spend up to ${moneyText({ amountMinor: most, currency: facts.currency })} in a month, more than your monthly ad spend limit of ${moneyText(cap)}.`,
      });
    }
  }
  return { issues, warnings };
}

export function checkAdSetStep(
  data: StoredAdSetData,
  campaign: CampaignStepData,
  facts: DraftFacts,
): StepCheck {
  const budget = checkBudget(data, campaign, facts);
  return result(
    [
      ...checkAudience(data, campaign, facts),
      ...budget.issues,
      ...checkSchedule(data, campaign, facts),
    ],
    budget.warnings,
  );
}
