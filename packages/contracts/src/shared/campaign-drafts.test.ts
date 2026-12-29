import { describe, expect, it } from 'vitest';
import { launchChecklistSchema } from './campaign-checklist.js';
import {
  campaignDraftSchema,
  createCampaignDraftRequestSchema,
  localDateTimeSchema,
  saveAdSetStepRequestSchema,
  saveCampaignStepRequestSchema,
  searchLocationsQuerySchema,
} from './campaign-drafts.js';
import {
  CALL_TO_ACTION_OPTIONS,
  CALL_TO_ACTIONS,
  LEAD_METHOD_OPTIONS,
  LEAD_METHODS,
  saveAdStepRequestSchema,
  saveLeadCollectionStepRequestSchema,
} from './campaign-ad-steps.js';
import { submitCampaignDraftRequestSchema } from './campaigns.js';

const step = { status: 'not_started', issues: [], warnings: [], savedAt: null };
const draft = {
  id: '01a2b6b7-9fab-717e-b72a-bc4607293f88',
  status: 'draft',
  schemaVersion: 1,
  version: 1,
  adAccount: {
    assetId: null,
    externalId: '1001001001',
    name: 'Sunrise Dental',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    warnings: [],
  },
  goals: [{ goal: 'leads', available: true }],
  targetingRules: {
    ageLocked: false,
    genderLocked: false,
    interestsAllowed: true,
    savedAudiencesAllowed: true,
    zipsAllowed: true,
    minRadiusKm: null,
    minRadiusKmEurope: null,
  },
  steps: {
    campaign: {
      ...step,
      data: {
        name: null,
        goal: null,
        specialAdCategories: null,
        budgetType: null,
        budgetLevel: 'campaign',
      },
    },
    adSet: {
      ...step,
      data: {
        locations: [],
        ageMin: 18,
        ageMax: 65,
        gender: 'all',
        interests: [],
        savedAudience: null,
        placements: { mode: 'automatic' },
        budget: null,
        startsAt: null,
        endsAt: null,
        startsAtUtc: null,
        endsAtUtc: null,
      },
    },
  },
  createdBy: { type: 'user', userId: '01a2b6b7-9fab-717e-b72a-bc4607293f89', name: 'Asha' },
  createdAt: '2026-12-27T09:00:00.000Z',
  updatedAt: '2026-12-27T09:00:00.000Z',
};

describe('campaign drafts', () => {
  it('parses a draft without steps 3 to 6, and with them: 5 and 6 are placeholders', () => {
    expect(campaignDraftSchema.safeParse(draft).error).toBeUndefined();
    const placeholder = { ...step, available: false, data: null };
    const full = {
      ...draft,
      steps: {
        ...draft.steps,
        ad: {
          ...step,
          available: true,
          data: {
            format: 'carousel',
            cards: [
              {
                mediaId: '01a2b6b7-9fab-717e-b72a-bc4607293f80',
                headline: null,
                description: null,
                imageStatus: 'sent',
              },
            ],
            primaryText: null,
            headline: null,
            description: null,
            callToAction: 'sign_up',
          },
          callToActions: ['sign_up'],
          policyCheck: null,
        },
        leadCollection: {
          ...step,
          available: true,
          data: { method: null, leadForm: null, landingPageUrl: null },
          methods: [{ method: 'instant_form', available: true }],
        },
        payment: placeholder,
        review: placeholder,
      },
    };
    expect(campaignDraftSchema.safeParse(full).error).toBeUndefined();
    expect(campaignDraftSchema.safeParse({ ...draft, extra: 1 }).success).toBe(false);
  });

  it('is submitted only with its version', () => {
    const { version } = draft;
    const submit = (body: unknown) => submitCampaignDraftRequestSchema.safeParse(body).success;
    expect(submit({ version })).toBe(true);
    expect(submit({ version, reason: 'New season' })).toBe(true);
    for (const body of [{}, { reason: 'New season' }, { version: 0 }, { version: '1' }]) {
      expect(submit(body)).toBe(false);
    }
  });

  it('creates from nothing, a name or an ad account', () => {
    expect(createCampaignDraftRequestSchema.safeParse({}).success).toBe(true);
    expect(createCampaignDraftRequestSchema.safeParse({ name: '  ' }).success).toBe(false);
    expect(createCampaignDraftRequestSchema.safeParse({ adAccountId: '1001' }).success).toBe(false);
  });

  it('step 1: a special ad category must be declared once, and "none" stands alone', () => {
    const ok = (specialAdCategories: unknown) =>
      saveCampaignStepRequestSchema.safeParse({ specialAdCategories }).success;
    expect(ok(['none'])).toBe(true);
    expect(ok(['housing', 'employment'])).toBe(true);
    expect(ok(null)).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok(['none', 'housing'])).toBe(false);
    expect(ok(['housing', 'housing'])).toBe(false);
    expect(ok(['credit'])).toBe(false);
  });

  it('step 2: locations and interests are IDs from the search, never names', () => {
    const ok = (body: unknown) => saveAdSetStepRequestSchema.safeParse(body).success;
    expect(ok({ locations: [{ type: 'city', key: '1023191', radiusKm: 25 }] })).toBe(true);
    expect(ok({ locations: [{ type: 'business_address', radiusKm: 5 }] })).toBe(true);
    expect(ok({ locations: [{ type: 'city', key: 'Chennai' }] })).toBe(false);
    expect(ok({ locations: [{ type: 'city', key: '1023191', name: 'Chennai' }] })).toBe(false);
    expect(ok({ locations: [{ type: 'country', key: 'IN', radiusKm: 5 }] })).toBe(false);
    const twice = { type: 'country', key: 'IN' };
    expect(ok({ locations: [twice, twice] })).toBe(false);
    expect(ok({ interests: [{ id: '6003306084421' }] })).toBe(true);
    expect(ok({ interests: [{ id: 'yoga' }] })).toBe(false);
    expect(ok({ placements: { mode: 'manual', platforms: [] } })).toBe(false);
    expect(ok({ budget: { amountMinor: 500.5, currency: 'INR' } })).toBe(false);
  });

  it('dates are wall-clock times that exist, without an offset', () => {
    const ok = (value: string) => localDateTimeSchema.safeParse(value).success;
    expect(ok('2026-12-30T09:00')).toBe(true);
    expect(ok('2028-02-29T00:00')).toBe(true);
    expect(ok('2026-02-29T09:00')).toBe(false);
    expect(ok('2026-12-30T24:00')).toBe(false);
    expect(ok('2026-12-30T09:00Z')).toBe(false);
    expect(ok('2026-12-30')).toBe(false);
  });

  it('the location search takes a comma-separated list of types', () => {
    expect(searchLocationsQuerySchema.parse({ q: ' chennai ', types: 'city,region' })).toEqual({
      q: 'chennai',
      types: ['city', 'region'],
    });
    expect(searchLocationsQuerySchema.safeParse({ q: 'c' }).success).toBe(false);
    expect(searchLocationsQuerySchema.safeParse({ q: 'chennai', types: 'planet' }).success).toBe(
      false,
    );
  });
});

describe('steps 3 and 4 (day 18)', () => {
  const url = (landingPageUrl: string) =>
    saveLeadCollectionStepRequestSchema.safeParse({ landingPageUrl }).success;

  it('a landing page is a public web address', () => {
    expect(url('https://sunrise.example.com/offer?utm=1#top')).toBe(true);
    expect(url('http://sunrise-dental.in')).toBe(true);
    for (const bad of [
      'sunrise.in',
      'ftp://sunrise.in',
      'https://localhost/offer',
      'https://10.0.0.1/offer',
      'https://2130706433/',
      'https://app.localhost',
      'https://crm.internal',
      'https://nas.local',
      'https://a:b@sunrise.in',
    ]) {
      expect(url(bad), bad).toBe(false);
    }
  });

  it('every button and way has a label', () => {
    expect(CALL_TO_ACTION_OPTIONS.map((o) => o.value)).toEqual([...CALL_TO_ACTIONS]);
    expect(LEAD_METHOD_OPTIONS.map((o) => o.value)).toEqual([...LEAD_METHODS]);
  });

  it('the server chooses where an image is at Meta, never the request', () => {
    const mediaId = '01a2b6b7-9fab-717e-b72a-bc4607293f80';
    expect(saveAdStepRequestSchema.safeParse({ cards: [{ mediaId }] }).success).toBe(true);
    expect(
      saveAdStepRequestSchema.safeParse({ cards: [{ mediaId, imageStatus: 'sent' }] }).success,
    ).toBe(false);
  });
});

describe('the pre-launch checklist (day 18)', () => {
  const item = {
    key: 'pixel',
    label: 'Pixel',
    status: 'warning',
    reason: 'No Pixel is chosen.',
    nextStep: 'Choose one.',
    fixIn: 'connected_accounts',
  };

  it('has only known items, results and places, and nothing extra', () => {
    const ok = (more: object) =>
      launchChecklistSchema.safeParse({ ready: true, items: [{ ...item, ...more }] }).success;
    expect(ok({})).toBe(true);
    expect(ok({ status: 'pass', nextStep: null, fixIn: null })).toBe(true);
    expect(ok({ key: 'something_else' })).toBe(false);
    expect(ok({ status: 'blocked' })).toBe(false);
    expect(ok({ fixIn: 'payment' })).toBe(false);
    expect(ok({ url: 'https://sunrise.in' })).toBe(false);
  });
});
