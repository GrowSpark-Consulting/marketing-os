/** What Meta is asked to make for a draft, and the UTM tags of a landing page (day 19, D29). */
import type { CampaignRow } from './campaign-store.js';
import { describe, expect, it } from 'vitest';
import { EMPTY_AD_STEP, type StoredAdData } from './ad-rules.js';
import { EMPTY_AD_SET_STEP, EMPTY_CAMPAIGN_STEP } from './campaign-rules.js';
import {
  currencySupported,
  fieldsFor,
  IncompletePlanError,
  referenceOf,
  withUtmTags,
  type SpecInput,
} from './campaign-spec.js';

const ID = (n: number) => `019b0000-0000-7000-8000-00000000000${String(n)}`;
const NOW = new Date('2026-12-28T06:00:00Z');

function row(more: object = {}, creative: object = {}): CampaignRow {
  const part = { name: 'Check-up', metaState: 'paused' };
  return {
    id: ID(1),
    name: 'Check-up',
    goal: 'leads',
    leadMethod: 'instant_form',
    budgetMinor: 50_000n,
    budgetType: 'daily',
    budgetLevel: 'campaign',
    startsAt: null,
    endsAt: null,
    metaCampaignId: '11',
    adSets: [{ ...part, id: ID(2), metaAdSetId: '22', ads: [{ ...part, id: ID(4) }] }],
    adCreatives: [{ ...part, id: ID(3), metaCreativeId: '33', destinationUrl: null, ...creative }],
    ...more,
  } as unknown as CampaignRow;
}
const AD: StoredAdData = {
  ...EMPTY_AD_STEP,
  format: 'single_image',
  cards: [{ mediaId: 'a', headline: null, description: null }],
  primaryText: 'Book now.',
  headline: 'Free check-up',
  callToAction: 'sign_up',
};
const LOCATION = {
  type: 'country' as const,
  key: 'IN',
  name: 'India',
  region: null,
  countryCode: 'IN',
  radiusKm: null,
};
const input = (more: Partial<SpecInput> = {}): SpecInput => ({
  row: row(),
  steps: {
    campaign: {
      data: { ...EMPTY_CAMPAIGN_STEP, specialAdCategories: ['none'] },
      savedAt: NOW.toISOString(),
    },
  },
  adSet: { ...EMPTY_AD_SET_STEP, locations: [LOCATION] },
  ad: AD,
  pageExternalId: '900',
  pixelExternalId: '800',
  leadFormExternalId: '700',
  imageHashes: new Map([
    ['a', 'hash-a'],
    ['b', 'hash-b'],
  ]),
  video: null,
  savedAudienceTargeting: null,
  now: NOW,
  ...more,
});

describe('campaign and ad set', () => {
  it('puts the budget on one level only', () => {
    const onCampaign = input();
    expect(fieldsFor('campaign', onCampaign)).toMatchObject({
      daily_budget: 50_000,
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
    });
    expect(fieldsFor('ad_set', onCampaign)).not.toHaveProperty('daily_budget');
    const onAdSet = input({
      row: row({
        budgetLevel: 'ad_set',
        budgetType: 'lifetime',
        endsAt: new Date('2027-01-10T18:30:00Z'),
      }),
    });
    const campaign = fieldsFor('campaign', onAdSet);
    expect(campaign).toMatchObject({ is_adset_budget_sharing_enabled: false });
    expect(campaign).not.toHaveProperty('lifetime_budget');
    expect(campaign).not.toHaveProperty('bid_strategy');
    expect(fieldsFor('ad_set', onAdSet)).toMatchObject({
      lifetime_budget: 50_000,
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      end_time: '2027-01-10T18:30:00+0000',
    });
  });

  it('names the countries only with a special ad category', () => {
    expect(fieldsFor('campaign', input())).not.toHaveProperty('special_ad_category_country');
    const housing = input();
    const data = { ...EMPTY_CAMPAIGN_STEP, specialAdCategories: ['housing' as const] };
    housing.steps = { campaign: { data, savedAt: NOW.toISOString() } };
    expect(fieldsFor('campaign', housing)).toMatchObject({
      special_ad_categories: ['HOUSING'],
      special_ad_category_country: ['IN'],
    });
  });

  it('tells Meta only a start that is still to come', () => {
    const at = (iso: string) =>
      fieldsFor('ad_set', input({ row: row({ startsAt: new Date(iso) }) })).start_time;
    expect(at('2026-12-30T03:30:00Z')).toBe('2026-12-30T03:30:00+0000');
    expect(at('2026-12-28T05:59:00Z')).toBeUndefined();
  });

  it('copies a saved audience, with the chosen places to show it, and never lets Meta widen it', () => {
    const adSet = {
      ...EMPTY_AD_SET_STEP,
      savedAudience: { id: '5', name: 'Old leads' },
      placements: { mode: 'manual' as const, platforms: ['facebook' as const] },
    };
    const saved = { age_min: 25, geo_locations: { countries: ['IN'] } };
    expect(fieldsFor('ad_set', input({ adSet, savedAudienceTargeting: saved })).targeting).toEqual({
      ...saved,
      publisher_platforms: ['facebook'],
      targeting_automation: { advantage_audience: 0 },
    });
    expect(() => fieldsFor('ad_set', input({ adSet }))).toThrow(IncompletePlanError);
  });
});

describe('creative and ad', () => {
  it('one image with an instant form', () => {
    expect(fieldsFor('creative', input()).object_story_spec).toEqual({
      page_id: '900',
      link_data: {
        link: 'https://fb.me/',
        message: 'Book now.',
        image_hash: 'hash-a',
        name: 'Free check-up',
        call_to_action: { type: 'SIGN_UP', value: { lead_gen_form_id: '700' } },
      },
    });
    expect(fieldsFor('ad', input())).toEqual({
      name: `Check-up ${referenceOf(ID(4))}`,
      adset_id: '22',
      creative: { creative_id: '33' },
    });
  });

  it('a carousel keeps its order, and every card has the button and its own or the shared text', () => {
    const url = 'https://a.example/?utm_source=facebook';
    const ad: StoredAdData = {
      ...AD,
      format: 'carousel',
      cards: [
        { mediaId: 'b', headline: 'Card one', description: null },
        { mediaId: 'a', headline: null, description: 'Second' },
      ],
    };
    const landing = row({ leadMethod: 'landing_page' }, { destinationUrl: url });
    const spec = fieldsFor('creative', input({ ad, row: landing })).object_story_spec;
    const button = { type: 'SIGN_UP', value: { link: url } };
    expect(spec).toMatchObject({
      link_data: {
        multi_share_optimized: false,
        multi_share_end_card: false,
        child_attachments: [
          { link: url, image_hash: 'hash-b', name: 'Card one', call_to_action: button },
          { image_hash: 'hash-a', name: 'Free check-up', description: 'Second' },
        ],
      },
    });
  });

  it('a video with its thumbnail; the link is part of the button (day 22, D32)', () => {
    const ad: StoredAdData = {
      ...AD,
      format: 'single_video',
      video: { mediaId: 'v', thumbnail: { source: 'suggested', id: '600' } },
      description: 'Only this week',
    };
    const video = { metaVideoId: '500', thumbnailHash: 'hash-t' };
    expect(fieldsFor('creative', input({ ad, video })).object_story_spec).toEqual({
      page_id: '900',
      video_data: {
        video_id: '500',
        image_hash: 'hash-t',
        message: 'Book now.',
        title: 'Free check-up',
        link_description: 'Only this week',
        call_to_action: {
          type: 'SIGN_UP',
          value: { lead_gen_form_id: '700', link: 'https://fb.me/' },
        },
      },
    });
    expect(() => fieldsFor('creative', input({ ad }))).toThrow('video at Meta');
  });

  it('refuses to guess what is missing', () => {
    expect(() => fieldsFor('creative', input({ leadFormExternalId: null }))).toThrow('lead form');
    expect(() => fieldsFor('creative', input({ imageHashes: new Map() }))).toThrow('image at Meta');
    expect(() => fieldsFor('campaign', input({ row: row({ goal: 'calls' }) }))).toThrow('calls');
  });
});

describe('withUtmTags', () => {
  const tag = (url: string) => withUtmTags(url, { campaignId: 'c1', adId: 'a1' });
  const ours = 'utm_source=facebook&utm_medium=paid&utm_campaign=c1&utm_content=a1';
  it.each([
    ['https://a.example', `https://a.example?${ours}`],
    ['https://a.example/x?', `https://a.example/x?${ours}`],
    ['https://a.example/x?q=a%20b&x=1+2#top', `https://a.example/x?q=a%20b&x=1+2&${ours}#top`],
    ['https://a.example/#a?b=1', `https://a.example/?${ours}#a?b=1`],
    [
      'https://a.example/?utm_campaign=mine&utm_source=x',
      'https://a.example/?utm_campaign=mine&utm_source=x&utm_medium=paid&utm_content=a1',
    ],
  ])('%s', (url, expected) => {
    expect(tag(url)).toBe(expected);
    // Tagging twice changes nothing.
    expect(tag(expected)).toBe(expected);
  });
});

it('knows the currencies Meta counts in other units', () => {
  expect(['INR', 'USD', 'EUR', 'JPY'].map(currencySupported)).toEqual([true, true, true, true]);
  expect(['HUF', 'IDR', 'KWD'].map(currencySupported)).toEqual([false, false, false]);
});
