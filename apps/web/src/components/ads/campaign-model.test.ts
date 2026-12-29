import {
  saveAdSetStepRequestSchema,
  saveAdStepRequestSchema,
  saveCampaignStepRequestSchema,
  saveLeadCollectionStepRequestSchema,
  type CampaignDraft,
} from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  NO_EDITS,
  textLength,
  toOpenStep,
  toStepBody,
  visibleIssues,
  withoutSent,
  type StepEdits,
} from './campaign-model';

// Only what toStepBody reads.
const DRAFT = { adAccount: { currency: 'INR' } } as CampaignDraft;
const adSet = (edits: StepEdits['ad_set']) =>
  toStepBody('ad_set', { ...NO_EDITS, ad_set: edits }, DRAFT);
const city = {
  type: 'city',
  key: '1018395',
  name: 'Chennai',
  region: 'Tamil Nadu',
  countryCode: 'IN',
} as const;

describe('toStepBody', () => {
  it('sends only what changed, and null for an emptied name', () => {
    expect(toStepBody('campaign', NO_EDITS, DRAFT).body).toEqual({});
    const { body } = toStepBody('campaign', { ...NO_EDITS, campaign: { name: '  ' } }, DRAFT);
    expect(body).toEqual({ name: null });
    expect(saveCampaignStepRequestSchema.safeParse(body).success).toBe(true);
  });

  it('sends places and interests by key, without names, and money in minor units', () => {
    const { body, problems } = adSet({
      locations: [
        { ...city, radiusKm: 25 },
        { ...city, type: 'zip', key: 'IN:600001', radiusKm: null },
        {
          type: 'business_address',
          key: null,
          name: 'Around',
          region: null,
          countryCode: null,
          radiusKm: 5,
        },
      ],
      interests: [{ id: '6003306084421', name: 'Yoga' }],
      budget: '1,500.50',
      startsAt: '2026-12-30T09:00',
      endsAt: '',
    });
    expect(problems).toEqual({});
    expect(body).toEqual({
      locations: [
        { type: 'city', key: '1018395', radiusKm: 25 },
        { type: 'zip', key: 'IN:600001' },
        { type: 'business_address', radiusKm: 5 },
      ],
      interests: [{ id: '6003306084421' }],
      budget: { amountMinor: 150050, currency: 'INR' },
      startsAt: '2026-12-30T09:00',
      endsAt: null,
    });
    expect(saveAdSetStepRequestSchema.safeParse(body).success).toBe(true);
  });

  it('names what cannot be sent as typed', () => {
    expect(adSet({ budget: 'a lot' }).problems).toHaveProperty('budget');
    expect(adSet({ budget: '1.234' }).problems.budget).toContain('decimals');
    expect(adSet({ locations: [{ ...city, radiusKm: 2.5 }] }).problems).toHaveProperty([
      'locations.0.radiusKm',
    ]);
    // A city without a distance is the city itself.
    expect(adSet({ locations: [{ ...city, radiusKm: null }] }).problems).toEqual({});
  });

  it('sends the images of an ad as one whole list of IDs, and emptied texts as null', () => {
    const mediaId = '01950000-0000-7000-8000-000000000001';
    const cards = [{ mediaId, headline: ' Smile ', description: '', imageStatus: 'sent' as const }];
    const { body } = toStepBody('ad', { ...NO_EDITS, ad: { cards, headline: ' ' } }, DRAFT);
    expect(body).toEqual({
      cards: [{ mediaId, headline: 'Smile', description: null }],
      headline: null,
    });
    expect(saveAdStepRequestSchema.safeParse(body).success).toBe(true);
  });

  it('sends a video by its ID with its thumbnail, and never its status', () => {
    const mediaId = '01950000-0000-7000-8000-000000000301';
    const video = { mediaId, thumbnail: { source: 'suggested' as const, id: '9000000001' } };
    const { body } = toStepBody('ad', { ...NO_EDITS, ad: { video } }, DRAFT);
    expect(body).toEqual({ video });
    expect(saveAdStepRequestSchema.safeParse(body).success).toBe(true);
    expect(toStepBody('ad', { ...NO_EDITS, ad: { video: null } }, DRAFT).body).toEqual({
      video: null,
    });
  });

  it('sends a form by its ID and only a public web address', () => {
    const lead = (edits: StepEdits['lead_collection']) =>
      toStepBody('lead_collection', { ...NO_EDITS, lead_collection: edits }, DRAFT);
    const { body, problems } = lead({ landingPageUrl: ' https://clinic-site.in/offer ' });
    expect(body).toEqual({ landingPageUrl: 'https://clinic-site.in/offer' });
    expect(problems).toEqual({});
    expect(saveLeadCollectionStepRequestSchema.safeParse(body).success).toBe(true);
    expect(lead({ landingPageUrl: '', leadForm: null }).body).toEqual({
      landingPageUrl: null,
      leadFormId: null,
    });
    for (const landingPageUrl of ['clinic-site.in', 'javascript:alert(1)', 'http://127.0.0.1/']) {
      expect(lead({ landingPageUrl }).problems).toHaveProperty('landingPageUrl');
    }
  });
});

describe('issues on screen', () => {
  const issues = [
    { path: 'name', code: 'required', message: 'Give a name.' },
    { path: 'locations.0.radiusKm', code: 'radius_out_of_range', message: 'Too far.' },
  ];

  it('shows an empty field only after Next', () => {
    expect(visibleIssues(issues, {}, false)).toEqual({ 'locations.0.radiusKm': 'Too far.' });
    expect(Object.keys(visibleIssues(issues, {}, true))).toHaveLength(2);
  });

  it('drops an issue about a field that was changed since', () => {
    expect(visibleIssues(issues, { locations: [] }, true)).toEqual({ name: 'Give a name.' });
  });
});

it('keeps what was typed while a save was running', () => {
  expect(withoutSent({ name: 'New', goal: 'leads' }, { name: 'Old', goal: 'leads' })).toEqual({
    name: 'New',
  });
});

it('opens the first step for an unknown one', () => {
  expect(toOpenStep('ad_set')).toBe('ad_set');
  expect(toOpenStep('payment')).toBe('campaign');
  expect(toOpenStep(undefined)).toBe('campaign');
  expect(toOpenStep('review')).toBe('review');
});

it('counts characters as a reader does, in any script', () => {
  expect(textLength(' Smile ')).toBe(5);
  expect(textLength('👨‍👩‍👧')).toBe(1);
  expect(textLength('நி')).toBe(1);
});
