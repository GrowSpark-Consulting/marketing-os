/** Day 18: every item of the pre-launch checklist, pass, warning and fail (D28). */
import { CHECKLIST_ITEMS, type ChecklistItemKey } from '@marketing-os/contracts';
import { SafeFetchError, type SafeFetchFailure } from '@marketing-os/core/fetch';
import { describe, expect, it } from 'vitest';
import { EMPTY_AD_STEP } from './ad-rules.js';
import { EMPTY_CAMPAIGN_STEP, type StepCheck } from './campaign-rules.js';
import { openLandingPage } from './landing-page.js';
import { launchChecklist, type ChecklistFacts } from './launch-checklist.js';

const valid: StepCheck = { status: 'valid', issues: [], warnings: [] };
const invalid = (path: string, code: StepCheck['issues'][number]['code']): StepCheck => ({
  status: 'invalid',
  issues: [{ path, code, message: `About ${path}.` }],
  warnings: [],
});
const ID = '01a2b755-0000-7000-8000-00000000000a';
const URL = 'https://sunrise.example.com/offer';

/** Everything in order, with an instant form. */
const FORM: ChecklistFacts = {
  steps: { campaign: valid, adSet: valid, ad: valid, leadCollection: valid },
  campaign: { ...EMPTY_CAMPAIGN_STEP, specialAdCategories: ['none'] },
  ad: { ...EMPTY_AD_STEP, cards: [{ mediaId: ID, headline: null, description: null }] },
  videoStatus: null,
  method: 'instant_form',
  leadForm: {
    id: ID,
    name: 'Check-up',
    status: 'active',
    pageExternalId: '2001001001',
    privacyPolicyUrl: 'https://sunrise.example.com/privacy',
    pageUsable: true,
    madeHere: true,
  },
  adAccount: {
    selected: true,
    problems: [],
    canRunAds: true,
    cannotRunReason: null,
    reasonText: null,
    nextStep: null,
    hasPaymentMethod: true,
    spendCap: { amountMinor: 10_000_000, currency: 'INR' },
  },
  page: { name: 'Sunrise Dental', usable: true },
  pixels: [{ receivesEvents: true }],
  spendLimit: { amountMinor: 5_000_000, currency: 'INR' },
  currency: 'INR',
  landingPage: null,
  policyFlags: 0,
};
/** The same with a video instead of an image (day 22). */
const VIDEO: ChecklistFacts = {
  ...FORM,
  ad: {
    ...EMPTY_AD_STEP,
    format: 'single_video',
    video: { mediaId: ID, thumbnail: { source: 'suggested', id: '6001001001' } },
  },
  videoStatus: 'ready',
};
/** The same with a landing page. */
const PAGE: ChecklistFacts = {
  ...FORM,
  method: 'landing_page',
  leadForm: null,
  landingPage: { url: URL, result: 'ok', checkedAt: '2026-12-27T06:00:00.000Z' },
};
const account = (more: object) => ({
  adAccount: FORM.adAccount === null ? null : { ...FORM.adAccount, ...more },
});
const item = (key: ChecklistItemKey, facts: ChecklistFacts) =>
  launchChecklist(facts).items.find((i) => i.key === key);

describe('the whole list', () => {
  it('everything in order: ready, only passes, only what applies, in the contract’s order', () => {
    for (const [facts, left] of [
      [FORM, ['landing_page', 'video']],
      [PAGE, ['privacy_link', 'video']],
      [VIDEO, ['landing_page', 'images']],
    ] as const) {
      const list = launchChecklist(facts);
      expect(list.ready).toBe(true);
      expect(new Set(list.items.map((i) => i.status))).toEqual(new Set(['pass']));
      expect(list.items.map((i) => i.key)).toEqual(
        CHECKLIST_ITEMS.filter((key) => !(left as readonly string[]).includes(key)),
      );
      expect(list.items.every((i) => i.nextStep === null && i.fixIn === null)).toBe(true);
    }
  });

  it('warnings never stop a campaign; one fail does', () => {
    const warned = launchChecklist({ ...FORM, pixels: [], policyFlags: 3 });
    expect(warned.items.filter((i) => i.status === 'warning')).toHaveLength(2);
    expect(warned.ready).toBe(true);
    expect(launchChecklist({ ...FORM, page: null }).ready).toBe(false);
  });
});

describe('each item', () => {
  const cases: [ChecklistItemKey, string, 'pass' | 'warning' | 'fail', ChecklistFacts][] = [
    [
      'steps_complete',
      'a step is open',
      'fail',
      { ...FORM, steps: { ...FORM.steps, adSet: invalid('locations', 'required') } },
    ],
    ['ad_account', 'gone', 'fail', { ...FORM, adAccount: null }],
    ['ad_account', 'not chosen', 'fail', { ...FORM, ...account({ selected: false }) }],
    [
      'ad_account',
      'disabled',
      'fail',
      { ...FORM, ...account({ canRunAds: false, cannotRunReason: 'disabled' }) },
    ],
    [
      'ad_account',
      'only the payment method is missing',
      'pass',
      { ...FORM, ...account({ canRunAds: false, cannotRunReason: 'no_payment_method' }) },
    ],
    ['payment_method', 'missing', 'fail', { ...FORM, ...account({ hasPaymentMethod: false }) }],
    ['payment_method', 'unknown', 'warning', { ...FORM, ...account({ hasPaymentMethod: null }) }],
    ['spend_limit_set', 'not set', 'fail', { ...FORM, spendLimit: null }],
    [
      'spend_limit_set',
      'other currency',
      'fail',
      { ...FORM, spendLimit: { amountMinor: 100, currency: 'USD' } },
    ],
    [
      'budget_within_limit',
      'over the limit',
      'fail',
      { ...FORM, steps: { ...FORM.steps, adSet: invalid('budget', 'budget_over_monthly_cap') } },
    ],
    [
      'budget_within_limit',
      'no budget',
      'fail',
      { ...FORM, steps: { ...FORM.steps, adSet: invalid('budget', 'required') } },
    ],
    [
      'special_ad_category',
      'not declared',
      'fail',
      { ...FORM, campaign: { ...FORM.campaign, specialAdCategories: null } },
    ],
    ['facebook_page', 'none', 'fail', { ...PAGE, page: null }],
    ['facebook_page', 'broken', 'fail', { ...PAGE, page: { name: 'Sunrise', usable: false } }],
    ['pixel', 'missing for a form', 'warning', { ...FORM, pixels: [] }],
    ['pixel', 'missing for a landing page', 'fail', { ...PAGE, pixels: [] }],
    [
      'pixel',
      'silent on a landing page',
      'warning',
      { ...PAGE, pixels: [{ receivesEvents: false }] },
    ],
    ['pixel', 'silent for a form', 'pass', { ...FORM, pixels: [{ receivesEvents: false }] }],
    ['images', 'none', 'fail', { ...FORM, ad: EMPTY_AD_STEP }],
    [
      'images',
      'the wrong shape',
      'fail',
      { ...FORM, steps: { ...FORM.steps, ad: invalid('cards.0.mediaId', 'image_shape') } },
    ],
    [
      'images',
      'only a text is missing',
      'pass',
      { ...FORM, steps: { ...FORM.steps, ad: invalid('headline', 'required') } },
    ],
    [
      'images',
      'will be cropped',
      'warning',
      {
        ...FORM,
        steps: {
          ...FORM.steps,
          ad: {
            ...valid,
            warnings: [{ path: 'cards.0.mediaId', code: 'image_will_be_cropped', message: 'x' }],
          },
        },
      },
    ],
    ['video', 'ready with a thumbnail', 'pass', VIDEO],
    // It may be submitted: the campaign waits for the video by itself.
    ['video', 'being prepared', 'warning', { ...VIDEO, videoStatus: 'processing' }],
    ['video', 'not sent yet', 'warning', { ...VIDEO, videoStatus: null }],
    [
      'video',
      'none chosen',
      'fail',
      {
        ...VIDEO,
        ad: { ...VIDEO.ad, video: null },
        steps: { ...FORM.steps, ad: invalid('video.mediaId', 'required') },
      },
    ],
    [
      'video',
      'refused by Facebook',
      'fail',
      {
        ...VIDEO,
        videoStatus: 'failed',
        steps: { ...FORM.steps, ad: invalid('video.mediaId', 'video_failed') },
      },
    ],
    [
      'video',
      'no thumbnail',
      'fail',
      { ...VIDEO, steps: { ...FORM.steps, ad: invalid('video.thumbnail', 'required') } },
    ],
    [
      'privacy_link',
      'missing on our own form',
      'fail',
      { ...FORM, leadForm: FORM.leadForm && { ...FORM.leadForm, privacyPolicyUrl: null } },
    ],
    [
      'privacy_link',
      'unknown on a form made at Meta',
      'warning',
      {
        ...FORM,
        leadForm: FORM.leadForm && { ...FORM.leadForm, privacyPolicyUrl: null, madeHere: false },
      },
    ],
    ['landing_page', 'never opened', 'fail', { ...PAGE, landingPage: null }],
    ['ad_policy', 'not checked', 'warning', { ...FORM, policyFlags: null }],
    ['ad_policy', 'flags', 'warning', { ...FORM, policyFlags: 2 }],
  ];
  it.each(cases)('%s: %s → %s', (key, _name, status, facts) => {
    const found = item(key, facts);
    expect(found?.status).toBe(status);
    // Anything but a pass says what to do and where.
    if (status !== 'pass') {
      expect(found?.nextStep).not.toBeNull();
      expect(found?.fixIn).not.toBeNull();
    }
    expect(launchChecklist(facts).ready).toBe(
      launchChecklist(facts).items.every((i) => i.status !== 'fail'),
    );
  });

  it('says nothing about a budget while there is no limit to compare it with', () => {
    expect(item('budget_within_limit', { ...FORM, spendLimit: null })).toBeUndefined();
  });

  it('says nothing about a Pixel, a form or a page before a way is chosen', () => {
    const keys = launchChecklist({ ...FORM, method: null }).items.map((i) => i.key);
    expect(keys).not.toEqual(expect.arrayContaining(['pixel']));
    expect(keys).not.toEqual(expect.arrayContaining(['privacy_link']));
    expect(keys).not.toEqual(expect.arrayContaining(['landing_page']));
  });

  it('uses the words of the ad account check', () => {
    const facts = {
      ...FORM,
      ...account({
        canRunAds: false,
        cannotRunReason: 'unsettled_payment',
        reasonText: 'Unpaid balance.',
        nextStep: 'Pay it.',
      }),
    };
    expect(item('ad_account', facts)).toMatchObject({
      reason: 'Unpaid balance.',
      nextStep: 'Pay it.',
      fixIn: 'connected_accounts',
    });
  });
});

describe('opening the landing page', () => {
  const now = new Date('2026-12-27T06:00:00.000Z');
  const failing = (reason: SafeFetchFailure, status?: number) => ({
    fetch: () => Promise.reject(new SafeFetchError(reason, status)),
  });
  it.each([
    ['http_error', 404, 'not_found', 'fail'],
    ['http_error', 410, 'not_found', 'fail'],
    ['http_error', 403, 'not_shown_to_us', 'warning'],
    ['http_error', 429, 'not_shown_to_us', 'warning'],
    ['http_error', 500, 'error', 'fail'],
    ['too_large', undefined, 'ok', 'pass'],
    ['too_many_redirects', undefined, 'redirects', 'fail'],
    ['address_refused', undefined, 'not_public', 'fail'],
    ['timeout', undefined, 'unreachable', 'fail'],
    ['unreachable', undefined, 'unreachable', 'fail'],
  ] as const)('%s %s → %s, %s', async (reason, status, result, outcome) => {
    const check = await openLandingPage(failing(reason, status), URL, now);
    expect(check).toEqual({ url: URL, result, checkedAt: '2026-12-27T06:00:00.000Z' });
    expect(item('landing_page', { ...PAGE, landingPage: check })?.status).toBe(outcome);
  });

  it('without a fetcher it is not checked, which does not pass', async () => {
    const check = await openLandingPage(null, URL, now);
    expect(check.result).toBe('not_checked');
    expect(item('landing_page', { ...PAGE, landingPage: check })?.status).toBe('fail');
  });

  it('a bug of ours is not a verdict about the page', async () => {
    const broken = { fetch: () => Promise.reject(new TypeError('bug')) };
    await expect(openLandingPage(broken, URL, now)).rejects.toThrow('bug');
  });
});
