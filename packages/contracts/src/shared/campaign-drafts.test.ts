import { describe, expect, it } from 'vitest';
import {
  campaignDraftSchema,
  createCampaignDraftRequestSchema,
  localDateTimeSchema,
  saveAdSetStepRequestSchema,
  saveCampaignStepRequestSchema,
  searchLocationsQuerySchema,
} from './campaign-drafts.js';

const step = { status: 'not_started', issues: [], warnings: [], savedAt: null };
const draft = {
  id: '01a2b6b7-9fab-717e-b72a-bc4607293f88',
  status: 'draft',
  schemaVersion: 1,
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
  it('parses a draft without steps 3 to 6, and with them as placeholders', () => {
    expect(campaignDraftSchema.safeParse(draft).error).toBeUndefined();
    const placeholder = { ...step, available: false, data: null };
    const full = {
      ...draft,
      steps: {
        ...draft.steps,
        ad: placeholder,
        leadCollection: placeholder,
        payment: placeholder,
        review: placeholder,
      },
    };
    expect(campaignDraftSchema.safeParse(full).error).toBeUndefined();
    expect(campaignDraftSchema.safeParse({ ...draft, extra: 1 }).success).toBe(false);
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
