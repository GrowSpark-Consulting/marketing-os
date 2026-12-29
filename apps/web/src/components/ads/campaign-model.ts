/**
 * The campaign wizard's steps: what people changed on screen, and its way to the API (contracts
 * shared/campaign-drafts.ts). Rules (ages, radius, budget…) are the server's: every save answers
 * with its issues. Only a value that cannot be sent at all is caught here.
 */
import {
  CAMPAIGN_DRAFT_LIMITS,
  landingPageUrlSchema,
  type AdCard,
  type AdSetStepData,
  type AdStepData,
  type AdVideo,
  type AdVideoThumbnail,
  type CampaignDraft,
  type CampaignDraftSummary,
  type CampaignStepData,
  type CampaignStepStatus,
  type DraftLocation,
  type LeadCollectionStepData,
} from '@marketing-os/contracts';
import type { BadgeTone } from '@/components/ui/badge';
import type { CampaignStepBodies, EditableStep } from '@/lib/api/endpoints-campaigns';
import { moneyToInputText, parseMoneyInput } from '@/lib/format';

/** The four steps a person fills in, in order. Payment has no screen yet; review is the checklist. */
export const EDIT_STEPS = [
  { step: 'campaign', key: 'campaign', label: 'Campaign' },
  { step: 'ad_set', key: 'adSet', label: 'Audience and budget' },
  { step: 'ad', key: 'ad', label: 'Ad' },
  { step: 'lead_collection', key: 'leadCollection', label: 'Lead collection' },
] as const satisfies readonly { step: EditableStep; key: string; label: string }[];

/** What the wizard can show. */
export type OpenStep = EditableStep | 'review';

export function toOpenStep(value: string | null | undefined): OpenStep {
  if (value === 'review') return value;
  return EDIT_STEPS.find((item) => item.step === value)?.step ?? 'campaign';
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

/** An image of the ad as shown: its own texts are '' when the ad's are used. */
export type CardEdit = {
  mediaId: string;
  headline: string;
  description: string;
  /** Null for an image that was not saved yet. */
  imageStatus: AdCard['imageStatus'] | null;
};

/** The video of the ad and the picture shown before it plays, as chosen. */
export type VideoEdit = { mediaId: string; thumbnail: AdVideoThumbnail | null };
/** The same with where the video is on its way to Facebook; `videoStatus` null: not sent yet. */
export type VideoView = VideoEdit &
  Pick<AdVideo, 'reason' | 'durationMs' | 'width' | 'height'> & {
    videoStatus: AdVideo['videoStatus'] | null;
  };

/** Only the fields touched since the last save, as shown on screen. */
export type StepEdits = {
  campaign: Partial<Omit<CampaignStepData, 'name'> & { name: string }>;
  ad_set: Partial<
    Pick<
      AdSetStepData,
      'locations' | 'interests' | 'savedAudience' | 'ageMin' | 'ageMax' | 'gender' | 'placements'
    > & { budget: string; startsAt: string; endsAt: string }
  >;
  ad: Partial<
    Pick<AdStepData, 'format' | 'callToAction'> & {
      cards: readonly CardEdit[];
      video: VideoEdit | null;
      primaryText: string;
      headline: string;
      description: string;
    }
  >;
  lead_collection: Partial<
    Pick<LeadCollectionStepData, 'method' | 'leadForm'> & { landingPageUrl: string }
  >;
};
export type AllEdits = { [S in EditableStep]: StepEdits[S] };
export const NO_EDITS: AllEdits = { campaign: {}, ad_set: {}, ad: {}, lead_collection: {} };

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

/** Cards as the API takes them: always the whole list, by asset ID. */
export function toCardInputs(cards: readonly CardEdit[]) {
  return cards.map(({ mediaId, headline, description }) => ({
    mediaId,
    headline: orNull(headline),
    description: orNull(description),
  }));
}

function toAdBody(edits: StepEdits['ad']): Outgoing<'ad'> {
  const { cards, video, primaryText, headline, description, ...rest } = edits;
  const body: CampaignStepBodies['ad'] = { ...rest };
  if (cards !== undefined) body.cards = toCardInputs(cards);
  if (video !== undefined) body.video = video;
  if (primaryText !== undefined) body.primaryText = orNull(primaryText);
  if (headline !== undefined) body.headline = orNull(headline);
  if (description !== undefined) body.description = orNull(description);
  return { body, problems: {} };
}

function toLeadCollectionBody(edits: StepEdits['lead_collection']): Outgoing<'lead_collection'> {
  const { method, leadForm, landingPageUrl } = edits;
  const body: CampaignStepBodies['lead_collection'] = {};
  const problems: Record<string, string> = {};
  if (method !== undefined) body.method = method;
  if (leadForm !== undefined) body.leadFormId = leadForm?.id ?? null;
  if (landingPageUrl !== undefined) {
    const url = orNull(landingPageUrl);
    // The contract's own check: a public web address, http or https.
    if (url !== null && !landingPageUrlSchema.safeParse(url).success) {
      problems.landingPageUrl =
        'Use the full address of a page everyone can open, such as https://yourwebsite.com/offer.';
    }
    body.landingPageUrl = url;
  }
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
    ad: () => toAdBody(edits.ad),
    lead_collection: () => toLeadCollectionBody(edits.lead_collection),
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

/** What is chosen now, with the server's status as long as it is about the same video. */
function videoView(data: AdStepData | undefined, edit: VideoEdit | null | undefined) {
  const saved = data?.video ?? null;
  const chosen = edit === undefined ? saved : edit;
  if (chosen === null) return null;
  const { mediaId, thumbnail } = chosen;
  const same = saved?.mediaId === mediaId ? saved : null;
  // A video is sent only for a video ad: until that is saved, it is not on its way.
  const sent = data?.format === 'single_video' || same?.videoStatus !== 'waiting';
  const view: VideoView = {
    mediaId,
    thumbnail,
    videoStatus: same !== null && sent ? same.videoStatus : null,
    reason: same?.reason ?? null,
    durationMs: same?.durationMs ?? null,
    width: same?.width ?? null,
    height: same?.height ?? null,
  };
  return view;
}

/** Step 3 as shown. */
export function adView(draft: CampaignDraft, { video, ...edits }: StepEdits['ad']) {
  const data = draft.steps.ad?.data;
  return {
    format: data?.format ?? null,
    cards: (data?.cards ?? []).map((card): CardEdit => ({
      ...card,
      headline: card.headline ?? '',
      description: card.description ?? '',
    })),
    primaryText: data?.primaryText ?? '',
    headline: data?.headline ?? '',
    description: data?.description ?? '',
    callToAction: data?.callToAction ?? null,
    ...edits,
    video: videoView(data, video),
  };
}

/** Step 4 as shown. The form and the address both stay while another way is chosen. */
export function leadCollectionView(draft: CampaignDraft, edits: StepEdits['lead_collection']) {
  const data = draft.steps.leadCollection?.data;
  return {
    method: data?.method ?? null,
    leadForm: data?.leadForm ?? null,
    landingPageUrl: data?.landingPageUrl ?? '',
    ...edits,
  };
}

/** Older browsers have no segmenter: a close count is enough for a hint. */
const segmenter =
  'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
/** Characters as a reader counts them, in any script (the server counts the same way). */
export function textLength(text: string): number {
  const trimmed = text.trim();
  return Array.from<unknown>(segmenter?.segment(trimmed) ?? trimmed).length;
}

/** The spend limit card in step 2, which the checklist leads to. */
export const SPEND_LIMIT_ID = 'spend-limit';

export const GENDER_LABELS: Readonly<Record<AdSetStepData['gender'], string>> = {
  all: 'Everyone',
  female: 'Women',
  male: 'Men',
};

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
