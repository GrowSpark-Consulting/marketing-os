/**
 * From a submitted draft to what Meta is asked to make (day 19, D29). Pure: the plan and our rows in, the
 * fields of the four objects out. Marketing API v27.0, read in Meta's docs on 28 Dec 2026.
 *
 * - Budget and bid strategy go on the level that has the budget, never on both.
 * - `advantage_audience: 0`: Meta must be told, and 1 would widen the audience the person chose.
 * - `multi_share_optimized: false`: the cards stay in the order the person chose.
 */
import type { LeadMethod } from '@marketing-os/contracts';
import {
  CALL_TO_ACTION_CODES,
  GOAL_MAPPING,
  metaTime,
  SPECIAL_AD_CATEGORY_CODES,
  targetingSpecOf,
  type AdObjectEdge,
} from '@marketing-os/connector-meta';
import type { StoredAdData } from './ad-rules.js';
import type { StoredAdSetData } from './campaign-rules.js';
import { partsOf, type CampaignRow } from './campaign-store.js';
import type { StoredSteps } from './draft-store.js';

/** Meta counts these currencies in other units than ISO 4217 does: an amount would be 10 to 100 times off. */
const OTHER_UNITS_AT_META: ReadonlySet<string> = new Set(
  // Whole units at Meta, cents in ISO; and three decimals in ISO, two at Meta.
  'COP CRC HUF IDR TWD KWD BHD JOD OMR TND IQD LYD'.split(' '),
);
export const currencySupported = (currency: string) => !OTHER_UNITS_AT_META.has(currency);

export type ObjectStep = 'campaign' | 'ad_set' | 'creative' | 'ad';
export const OBJECT_STEPS: readonly ObjectStep[] = ['campaign', 'ad_set', 'creative', 'ad'];
export const EDGE: Readonly<Record<ObjectStep, AdObjectEdge>> = {
  campaign: 'campaigns',
  ad_set: 'adsets',
  creative: 'adcreatives',
  ad: 'ads',
};

/** Our mark in an object's name at Meta, so it can be found again: the random part of our own ID. */
export const referenceOf = (rowId: string) => `[MOS-${rowId.replaceAll('-', '').slice(-12)}]`;
const nameAtMeta = (row: { id: string; name: string }) => `${row.name} ${referenceOf(row.id)}`;

/** A link in an ad with an instant form is not opened; Meta wants this one. */
const INSTANT_FORM_LINK = 'https://fb.me/';

/**
 * The landing page with the tags that lead a lead back to its campaign. What the address has already stays
 * as it is, a utm tag of its own included.
 */
export function withUtmTags(url: string, ids: { campaignId: string; adId: string }): string {
  const [beforeHash = '', ...hash] = url.split('#');
  const [path = '', ...rest] = beforeHash.split('?');
  const query = rest.join('?');
  const present = new URLSearchParams(query);
  const tags = {
    utm_source: 'facebook',
    utm_medium: 'paid',
    utm_campaign: ids.campaignId,
    utm_content: ids.adId,
  };
  const missing = Object.entries(tags)
    .filter(([key]) => !present.has(key))
    .map(([key, value]) => `${key}=${value}`);
  const all = [...(query === '' ? [] : [query.replace(/&$/, '')]), ...missing].join('&');
  return `${path}${all === '' ? '' : `?${all}`}${hash.length === 0 ? '' : `#${hash.join('#')}`}`;
}

export interface SpecInput {
  row: CampaignRow;
  steps: StoredSteps;
  adSet: StoredAdSetData;
  ad: StoredAdData;
  pageExternalId: string | null;
  pixelExternalId: string | null;
  leadFormExternalId: string | null;
  /** Meta's hash of each image, by asset ID. */
  imageHashes: ReadonlyMap<string, string>;
  /** Day 22: the video at Meta and the hash of its still picture; null for an ad with images. */
  video: { metaVideoId: string; thumbnailHash: string } | null;
  /** The targeting of the chosen saved audience, read from Meta. */
  savedAudienceTargeting: Record<string, unknown> | null;
  now: Date;
}

/** Something the checklist should have asked for is not there. */
export class IncompletePlanError extends Error {
  constructor(what: string) {
    super(`The campaign plan has no ${what}.`);
    this.name = 'IncompletePlanError';
  }
}
function need<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new IncompletePlanError(what);
  return value;
}

function mapping(row: CampaignRow) {
  const method = row.leadMethod as LeadMethod;
  const settings =
    row.goal === 'leads' && (method === 'instant_form' || method === 'landing_page')
      ? GOAL_MAPPING.leads[method]
      : undefined;
  return need(settings, `Meta settings for ${row.goal} with ${row.leadMethod}`);
}

const budgetFields = (row: CampaignRow) => ({
  [row.budgetType === 'daily' ? 'daily_budget' : 'lifetime_budget']: Number(row.budgetMinor),
  bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
});

function campaignFields({ row, steps, adSet }: SpecInput) {
  const categories = need(steps.campaign?.data.specialAdCategories, 'special ad category');
  const declared = categories.filter((category) => category !== 'none');
  const countries = [
    ...new Set(adSet.locations.flatMap((l) => (l.countryCode === null ? [] : [l.countryCode]))),
  ];
  return {
    name: nameAtMeta(row),
    objective: mapping(row).objective,
    special_ad_categories: categories.map((category) => SPECIAL_AD_CATEGORY_CODES[category]),
    ...(declared.length === 0 || countries.length === 0
      ? {}
      : { special_ad_category_country: countries }),
    ...(row.budgetLevel === 'campaign'
      ? budgetFields(row)
      : { is_adset_budget_sharing_enabled: false }),
  };
}

function targeting({ adSet, savedAudienceTargeting }: SpecInput): Record<string, unknown> {
  const platforms = adSet.placements.mode === 'manual' ? adSet.placements.platforms : null;
  const spec =
    adSet.savedAudience === null
      ? targetingSpecOf({ ...adSet, platforms })
      : {
          ...need(savedAudienceTargeting, 'targeting of the saved audience'),
          ...(platforms === null ? {} : { publisher_platforms: [...platforms] }),
        };
  return { ...spec, targeting_automation: { advantage_audience: 0 } };
}

function adSetFields(input: SpecInput) {
  const { row, now } = input;
  const settings = mapping(row);
  const promoted: Record<string, string> = {};
  if (settings.promotedObject.includes('page_id')) {
    promoted.page_id = need(input.pageExternalId, 'Page');
  }
  if (settings.promotedObject.includes('pixel_id')) {
    promoted.pixel_id = need(input.pixelExternalId, 'Pixel');
    promoted.custom_event_type = 'LEAD';
  }
  const start = startForMeta(row, now);
  return {
    name: nameAtMeta(partsOf(row).adSet),
    campaign_id: need(row.metaCampaignId, 'campaign at Meta'),
    billing_event: 'IMPRESSIONS',
    optimization_goal: settings.optimizationGoal,
    ...(settings.destinationType === null ? {} : { destination_type: settings.destinationType }),
    promoted_object: promoted,
    targeting: targeting(input),
    ...(start === null ? {} : { start_time: metaTime(start) }),
    ...(row.endsAt === null ? {} : { end_time: metaTime(row.endsAt) }),
    ...(row.budgetLevel === 'ad_set' ? budgetFields(row) : {}),
  };
}

/** The start Meta is told: only one that is still to come. */
export const startForMeta = (row: Pick<CampaignRow, 'startsAt'>, now: Date): Date | null =>
  row.startsAt !== null && row.startsAt > now ? row.startsAt : null;

function creativeFields(input: SpecInput) {
  const { row, ad } = input;
  const { creative } = partsOf(row);
  const instantForm = row.leadMethod === 'instant_form';
  const link = instantForm ? INSTANT_FORM_LINK : need(creative.destinationUrl, 'landing page');
  const button = {
    type: CALL_TO_ACTION_CODES[need(ad.callToAction, 'button')],
    value: instantForm
      ? { lead_gen_form_id: need(input.leadFormExternalId, 'lead form') }
      : { link },
  };
  const hash = (mediaId: string) => need(input.imageHashes.get(mediaId), 'image at Meta');
  const text = (key: string, value: string | null) => (value === null ? {} : { [key]: value });
  if (ad.format === 'single_video') {
    const video = need(input.video, 'video at Meta');
    return {
      name: nameAtMeta(creative),
      object_story_spec: {
        page_id: need(input.pageExternalId, 'Page'),
        video_data: {
          video_id: video.metaVideoId,
          image_hash: video.thumbnailHash,
          message: need(ad.primaryText, 'text'),
          ...text('title', ad.headline),
          ...text('link_description', ad.description),
          // The link is part of the button: `video_data` has none of its own.
          call_to_action: { ...button, value: { ...button.value, link } },
        },
      },
    };
  }
  const [first] = ad.cards;
  const linkData =
    ad.format === 'carousel'
      ? {
          link,
          message: need(ad.primaryText, 'text'),
          call_to_action: button,
          multi_share_optimized: false,
          multi_share_end_card: false,
          child_attachments: ad.cards.map((card) => ({
            link,
            image_hash: hash(card.mediaId),
            ...text('name', card.headline ?? ad.headline),
            ...text('description', card.description ?? ad.description),
            call_to_action: button,
          })),
        }
      : {
          link,
          message: need(ad.primaryText, 'text'),
          image_hash: hash(need(first, 'image').mediaId),
          ...text('name', ad.headline),
          ...text('description', ad.description),
          call_to_action: button,
        };
  return {
    name: nameAtMeta(creative),
    object_story_spec: { page_id: need(input.pageExternalId, 'Page'), link_data: linkData },
  };
}

function adFields({ row }: SpecInput) {
  const { adSet, creative, ad } = partsOf(row);
  return {
    name: nameAtMeta(ad),
    adset_id: need(adSet.metaAdSetId, 'ad set at Meta'),
    creative: { creative_id: need(creative.metaCreativeId, 'creative at Meta') },
  };
}

/** What Meta is asked to make in this step; `createPausedObject` adds the status. */
export function fieldsFor(step: ObjectStep, input: SpecInput): Record<string, unknown> {
  switch (step) {
    case 'campaign':
      return campaignFields(input);
    case 'ad_set':
      return adSetFields(input);
    case 'creative':
      return creativeFields(input);
    case 'ad':
      return adFields(input);
  }
}
