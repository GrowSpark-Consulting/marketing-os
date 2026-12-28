import {
  saveAdSetStepRequestSchema,
  saveCampaignStepRequestSchema,
  type CampaignDraft,
} from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  NO_EDITS,
  toEditableStep,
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
  expect(toEditableStep('ad_set')).toBe('ad_set');
  expect(toEditableStep('payment')).toBe('campaign');
  expect(toEditableStep(undefined)).toBe('campaign');
});
