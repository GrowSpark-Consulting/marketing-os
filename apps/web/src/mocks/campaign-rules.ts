/**
 * The rules of the mock campaign drafts, a short version of packages/gateway/src/meta/campaign-rules.ts:
 * the same codes and sentences for what the wizard shows most, so its screens can be built and tested
 * without the API. The real rules are the server's.
 */
import {
  CAMPAIGN_DRAFT_LIMITS as LIMITS,
  type AdSetStepData,
  type CampaignStepData,
  type CampaignStepIssue,
  type CampaignStepStatus,
  type CampaignStepWarning,
  type Money,
  type TargetingRules,
} from '@marketing-os/contracts';
import { formatMoney, wallTimeToUtc } from '@/lib/format';

export type StepCheck = {
  status: CampaignStepStatus;
  issues: CampaignStepIssue[];
  warnings: CampaignStepWarning[];
};
export type StoredAdSet = Omit<AdSetStepData, 'startsAtUtc' | 'endsAtUtc'>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** The mock ad account's minimum budget: ₹100.00 a day. */
const MINIMUM_MINOR = 10_000;
const SPECIAL_RADIUS_KM = 25;

export const NOT_STARTED: StepCheck = { status: 'not_started', issues: [], warnings: [] };

export function result(issues: CampaignStepIssue[], warnings: CampaignStepWarning[]): StepCheck {
  const status =
    issues.length === 0
      ? 'valid'
      : issues.every((issue) => issue.code === 'required')
        ? 'incomplete'
        : 'invalid';
  return { status, issues, warnings };
}

const isRestricted = (campaign: CampaignStepData) =>
  (campaign.specialAdCategories ?? []).some(
    (category) => category !== 'none' && category !== 'issues_elections_politics',
  );

export function targetingRulesOf(campaign: CampaignStepData): TargetingRules {
  const restricted = isRestricted(campaign);
  return {
    ageLocked: restricted,
    genderLocked: restricted,
    interestsAllowed: !restricted,
    savedAudiencesAllowed: !restricted,
    zipsAllowed: !restricted,
    minRadiusKm: restricted ? SPECIAL_RADIUS_KM : null,
    minRadiusKmEurope: restricted ? 15 : null,
  };
}

export function checkCampaign(data: CampaignStepData): StepCheck {
  const issues: CampaignStepIssue[] = [];
  const required = (path: string, message: string) =>
    issues.push({ path, code: 'required', message });
  if (data.name === null) required('name', 'Give the campaign a name.');
  if (data.goal === null) required('goal', 'Choose a goal.');
  if (data.specialAdCategories === null) {
    required(
      'specialAdCategories',
      'Say whether the ad is about housing, jobs, credit or money, or social issues. Facebook requires an answer.',
    );
  }
  if (data.budgetType === null) required('budgetType', 'Choose a daily or a total budget.');
  return result(issues, []);
}

export function checkAdSet(
  data: StoredAdSet,
  campaign: CampaignStepData,
  facts: {
    currency: string;
    timezone: string;
    hasAddress: boolean;
    now: number;
    /** The ad account's monthly spend limit. */
    limit: Money | null;
  },
): StepCheck {
  const issues: CampaignStepIssue[] = [];
  const warnings: CampaignStepWarning[] = [];
  const add = (path: string, code: CampaignStepIssue['code'], message: string) =>
    issues.push({ path, code, message });
  const restricted = isRestricted(campaign);
  const allAges = data.ageMin === LIMITS.ageMin && data.ageMax === LIMITS.ageMax;

  if (data.ageMin > data.ageMax) {
    add('ageMax', 'age_order', 'The oldest age must not be lower than the youngest.');
  }
  if (data.savedAudience === null && data.locations.length === 0) {
    add('locations', 'required', 'Choose at least one location.');
  }
  data.locations.forEach(({ type, radiusKm }, index) => {
    const path = `locations.${String(index)}`;
    if (type === 'business_address' && !facts.hasAddress) {
      add(
        path,
        'business_address_missing',
        'Add your address to the Business Brain first, or choose another location.',
      );
    }
    if (type !== 'city' && type !== 'business_address') return;
    const lowest = type === 'city' ? LIMITS.cityRadiusMinKm : LIMITS.addressRadiusMinKm;
    if (radiusKm !== null && (radiusKm < lowest || radiusKm > LIMITS.radiusMaxKm)) {
      add(
        `${path}.radiusKm`,
        'radius_out_of_range',
        `Choose a distance from ${String(lowest)} to ${String(LIMITS.radiusMaxKm)} km.`,
      );
    } else if (restricted && (radiusKm === null || radiusKm < SPECIAL_RADIUS_KM)) {
      add(
        `${path}.radiusKm`,
        'special_category_radius',
        `For this special ad category, choose at least ${String(SPECIAL_RADIUS_KM)} km around the place.`,
      );
    }
  });
  if (restricted && !allAges) {
    add(
      data.ageMin === LIMITS.ageMin ? 'ageMax' : 'ageMin',
      'special_category_age',
      'For this special ad category Facebook only allows all ages, 18 to 65+.',
    );
  }
  if (restricted && data.gender !== 'all') {
    add(
      'gender',
      'special_category_gender',
      'For this special ad category Facebook does not allow choosing a gender.',
    );
  }
  if (restricted && data.interests.length > 0) {
    add(
      'interests',
      'special_category_interests',
      'For this special ad category interests cannot be used. Remove them.',
    );
  }

  const { budget } = data;
  if (budget === null) add('budget', 'required', 'Set a budget.');
  else if (budget.amountMinor < MINIMUM_MINOR) {
    const least = formatMoney({ amountMinor: MINIMUM_MINOR, currency: facts.currency }, 'en-IN');
    add(
      'budget',
      'budget_below_minimum',
      `Facebook needs at least ${least} a day for this ad account.`,
    );
  } else if (facts.limit === null) {
    warnings.push({
      path: 'budget',
      code: 'monthly_cap_not_set',
      message: 'Set a monthly spend limit for this ad account before you publish.',
    });
  } else {
    // Close enough for a mock: a daily budget over a long month, without other campaigns.
    const planned = budget.amountMinor * (campaign.budgetType === 'lifetime' ? 1 : 31);
    const over = planned - facts.limit.amountMinor;
    const text = (amountMinor: number) =>
      formatMoney({ amountMinor, currency: facts.currency }, 'en-IN');
    if (over > 0) {
      add(
        'budget',
        'budget_over_monthly_cap',
        `This would exceed your ${text(facts.limit.amountMinor)} monthly limit by ${text(over)}: up to ${text(planned)} planned.`,
      );
    }
  }

  const moment = (time: string | null) =>
    time === null ? null : Date.parse(wallTimeToUtc(time, facts.timezone) ?? '');
  const start = moment(data.startsAt);
  const end = moment(data.endsAt);
  if (start !== null && start < facts.now - 60_000) {
    add(
      'startsAt',
      'start_in_past',
      'The start is in the past. Choose a later time, or leave it empty to start at once.',
    );
  }
  if (end === null) {
    if (campaign.budgetType === 'lifetime') {
      add('endsAt', 'end_required', 'A total budget needs an end date.');
    }
  } else if (end <= (start ?? facts.now)) {
    add('endsAt', 'end_before_start', 'The end must be after the start.');
  } else if (campaign.budgetType === 'daily' && end - (start ?? facts.now) <= DAY_MS) {
    add(
      'endsAt',
      'run_too_short',
      'With a daily budget the campaign must run for more than 24 hours. Choose a later end or a total budget.',
    );
  }
  return result(issues, warnings);
}
