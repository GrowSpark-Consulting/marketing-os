/**
 * The campaign wizard's steps: what people changed on screen, and its way to the API (contracts
 * shared/campaign-drafts.ts). Rules (ages, radius, budget…) are the server's: every save answers
 * with its issues. Only a value that cannot be sent at all is caught here.
 */
import {
  CAMPAIGN_DRAFT_LIMITS,
  type AdSetStepData,
  type CampaignDraft,
  type CampaignDraftSummary,
  type CampaignStepData,
  type CampaignStepStatus,
  type DraftLocation,
} from '@marketing-os/contracts';
import type { BadgeTone } from '@/components/ui/badge';
import type { CampaignStepBodies, EditableStep } from '@/lib/api/endpoints-campaigns';
import { moneyToInputText, parseMoneyInput } from '@/lib/format';

/** The six steps in order; one without `edit` has no screen yet. */
export const WIZARD_STEPS = [
  { step: 'campaign', key: 'campaign', label: 'Campaign', edit: true },
  { step: 'ad_set', key: 'adSet', label: 'Audience and budget', edit: true },
  { step: 'ad', key: 'ad', label: 'Ad', edit: false },
  { step: 'lead_collection', key: 'leadCollection', label: 'Lead collection', edit: false },
  { step: 'payment', key: 'payment', label: 'Payment', edit: false },
  { step: 'review', key: 'review', label: 'Review', edit: false },
] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number]['step'];

export function toEditableStep(value: string | null | undefined): EditableStep {
  const found = WIZARD_STEPS.find((item) => item.step === value);
  return found?.edit === true ? found.step : 'campaign';
}

export const STEP_BADGES: Readonly<Record<CampaignStepStatus, { label: string; tone: BadgeTone }>> =
  {
    not_started: { label: 'Not started', tone: 'neutral' },
    incomplete: { label: 'Not finished', tone: 'warning' },
    invalid: { label: 'Needs a change', tone: 'danger' },
    valid: { label: 'Done', tone: 'success' },
  };

/** Steps 1 to 4 are what a person fills in; payment and review follow with submitting. */
export function progressText(draft: CampaignDraftSummary): string {
  const { campaign, adSet, ad, leadCollection } = draft.stepStatuses;
  const done = [campaign, adSet, ad, leadCollection].filter((status) => status === 'valid').length;
  return `${String(done)} of 4 steps done`;
}

// ---- What people changed ---------------------------------------------------------------------------

/** Only the fields touched since the last save, as shown on screen. */
export type StepEdits = {
  campaign: Partial<Omit<CampaignStepData, 'name'> & { name: string }>;
  ad_set: Partial<
    Pick<
      AdSetStepData,
      'locations' | 'interests' | 'savedAudience' | 'ageMin' | 'ageMax' | 'gender' | 'placements'
    > & { budget: string; startsAt: string; endsAt: string }
  >;
};
export type AllEdits = { [S in EditableStep]: StepEdits[S] };
export const NO_EDITS: AllEdits = { campaign: {}, ad_set: {} };

export type Problems = Readonly<Record<string, string>>;
type Outgoing<S extends EditableStep> = { body: CampaignStepBodies[S]; problems: Problems };

const orNull = (text: string) => (text.trim() === '' ? null : text.trim());

function toCampaignBody(edits: StepEdits['campaign']): Outgoing<'campaign'> {
  const { name, ...rest } = edits;
  return { body: { ...rest, ...(name === undefined ? {} : { name: orNull(name) }) }, problems: {} };
}

/** Locations as the API takes them: the keys the search gave, never the names. */
function toLocationInputs(locations: readonly DraftLocation[], problems: Record<string, string>) {
  return locations.map((location, index) => {
    const { type, radiusKm } = location;
    // The server checks the real limits; it cannot take nothing, zero or a part of a kilometre.
    const sendable = radiusKm !== null && Number.isInteger(radiusKm) && radiusKm >= 1;
    if (type === 'business_address' ? !sendable : radiusKm !== null && !sendable) {
      problems[`locations.${String(index)}.radiusKm`] =
        `Give a whole number of kilometres, up to ${String(CAMPAIGN_DRAFT_LIMITS.radiusMaxKm)}.`;
    }
    const key = location.key ?? '';
    if (type === 'business_address') return { type, radiusKm: radiusKm ?? 0 };
    return type === 'city' ? { type, key, radiusKm } : { type, key };
  });
}

export const MONEY_PROBLEMS = {
  invalid: 'Use an amount such as 1500 or 1500.50.',
  too_many_decimals: 'This currency does not have that many decimals.',
} as const;

function toAdSetBody(edits: StepEdits['ad_set'], currency: string): Outgoing<'ad_set'> {
  const problems: Record<string, string> = {};
  const { locations, interests, savedAudience, budget, startsAt, endsAt, ...rest } = edits;
  const body: CampaignStepBodies['ad_set'] = { ...rest };
  if (locations !== undefined) body.locations = toLocationInputs(locations, problems);
  if (interests !== undefined) body.interests = interests.map(({ id }) => ({ id }));
  if (savedAudience !== undefined) {
    body.savedAudience = savedAudience === null ? null : { id: savedAudience.id };
  }
  if (budget !== undefined) {
    const parsed = parseMoneyInput(budget, currency);
    if (parsed.ok) body.budget = { amountMinor: parsed.amountMinor, currency };
    else if (parsed.reason === 'empty') body.budget = null;
    else problems.budget = MONEY_PROBLEMS[parsed.reason];
  }
  if (startsAt !== undefined) body.startsAt = orNull(startsAt);
  if (endsAt !== undefined) body.endsAt = orNull(endsAt);
  return { body, problems };
}

/** The request for a step's changes, and what cannot be sent as typed. */
export function toStepBody<S extends EditableStep>(
  step: S,
  edits: AllEdits,
  draft: CampaignDraft,
): Outgoing<S> {
  const build: { [K in EditableStep]: () => Outgoing<K> } = {
    campaign: () => toCampaignBody(edits.campaign),
    ad_set: () => toAdSetBody(edits.ad_set, draft.adAccount.currency),
  };
  return build[step]();
}

/** `edits` without the fields that were sent and not changed again while the save was running. */
export function withoutSent<T extends object>(edits: T, sent: T): T {
  return Object.fromEntries(
    Object.entries(edits).filter(([key, value]) => sent[key as keyof T] !== value),
  ) as T;
}

/** Step 2 as shown: the saved values with the changes on top. */
export function adSetView(draft: CampaignDraft, edits: StepEdits['ad_set']) {
  const { data } = draft.steps.adSet;
  return {
    ...data,
    budget: data.budget === null ? '' : moneyToInputText(data.budget),
    startsAt: data.startsAt ?? '',
    endsAt: data.endsAt ?? '',
    ...edits,
  };
}

/** A saved audience brings its own people and places, so the others go back to their start. */
export const NO_OWN_AUDIENCE = {
  locations: [],
  interests: [],
  gender: 'all',
  ageMin: CAMPAIGN_DRAFT_LIMITS.ageMin,
  ageMax: CAMPAIGN_DRAFT_LIMITS.ageMax,
} as const satisfies StepEdits['ad_set'];

export const locationId = (location: { type: string; key: string | null }) =>
  `${location.type}:${location.key ?? ''}`;

const LOCATION_TYPE_LABELS: Readonly<Record<DraftLocation['type'], string>> = {
  country: 'Country',
  region: 'State',
  city: 'City',
  zip: 'Postcode',
  business_address: 'Your address',
};

export function locationDetails(location: {
  type: DraftLocation['type'];
  region: string | null;
  countryCode: string | null;
}): string {
  return [LOCATION_TYPE_LABELS[location.type], location.region, location.countryCode]
    .filter((part) => part !== null)
    .join(' · ');
}

// ---- Issues ----------------------------------------------------------------------------------------

/** The field of an issue: `locations.0.radiusKm` belongs to `locations`. */
const fieldOf = (path: string) => path.split('.')[0] ?? path;

type Finding = { path: string; code: string; message: string };

/**
 * The saved step's issues to show by path. Empty fields wait for "Next" (`showRequired`), and an
 * issue about a field that was changed since is out of date until the next save.
 */
export function visibleIssues(
  issues: readonly Finding[],
  edited: object,
  showRequired: boolean,
): Problems {
  const shown: Record<string, string> = {};
  for (const { path, code, message } of issues) {
    if (code === 'required' && !showRequired) continue;
    if (fieldOf(path) in edited) continue;
    shown[path] ??= message;
  }
  return shown;
}
