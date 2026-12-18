import { describe, expect, it } from 'vitest';
import {
  countDrafts,
  draftTargets,
  isBlankValue,
  missingRequiredFields,
  validateBrainItem,
  type BrainEditorModel,
  type BrainItemInput,
} from './brain-model';

const model: BrainEditorModel = {
  sections: [
    {
      id: 'profile',
      title: 'Profile',
      fields: [
        {
          key: 'name',
          label: 'Business name',
          kind: 'text',
          required: true,
          accepted: 'GrowSpark',
          draft: null,
        },
        {
          key: 'description',
          label: 'Description',
          kind: 'longText',
          required: true,
          accepted: null,
          draft: 'Marketing for small businesses.',
        },
        {
          key: 'languages',
          label: 'Languages',
          kind: 'list',
          required: false,
          accepted: [],
          draft: ['English', 'Tamil'],
        },
      ],
    },
    {
      id: 'tone',
      title: 'Tone',
      fields: [
        {
          key: 'voice',
          label: 'Voice',
          kind: 'text',
          required: true,
          accepted: '   ',
          draft: null,
        },
      ],
    },
  ],
  items: {
    service: [
      { id: 's1', status: 'accepted', title: 'SEO', description: null, price: null },
      { id: 's2', status: 'draft', title: 'Ads', description: null, price: null },
    ],
    offer: [],
    audience: [{ id: 'a1', status: 'draft', title: 'Clinics', description: null }],
  },
};

describe('isBlankValue', () => {
  it('treats null, whitespace and empty lists as blank', () => {
    expect(isBlankValue(null)).toBe(true);
    expect(isBlankValue('  ')).toBe(true);
    expect(isBlankValue([])).toBe(true);
    expect(isBlankValue([' '])).toBe(true);
    expect(isBlankValue('x')).toBe(false);
    expect(isBlankValue(['x'])).toBe(false);
  });
});

describe('countDrafts', () => {
  it('counts field drafts and drafted items', () => {
    expect(countDrafts(model)).toBe(4);
  });
});

describe('draftTargets', () => {
  it('lists every pending draft for Accept all / Reject all', () => {
    expect(draftTargets(model)).toEqual([
      { type: 'field', sectionId: 'profile', key: 'description' },
      { type: 'field', sectionId: 'profile', key: 'languages' },
      { type: 'item', kind: 'service', id: 's2' },
      { type: 'item', kind: 'audience', id: 'a1' },
    ]);
  });
});

describe('missingRequiredFields', () => {
  it('lists required fields without an accepted value; a draft alone does not count', () => {
    expect(missingRequiredFields(model).map((field) => field.key)).toEqual([
      'description',
      'voice',
    ]);
  });
});

describe('validateBrainItem', () => {
  const base: BrainItemInput = {
    title: 'Diwali offer',
    description: '',
    priceText: '',
    priceNote: '',
    currency: 'INR',
    startsOn: '',
    endsOn: '',
  };

  it('needs a title', () => {
    expect(validateBrainItem('service', { ...base, title: '  ' })).toEqual({
      ok: false,
      errors: { title: 'Enter a name.' },
    });
  });

  it('turns a service price into minor units; an empty price means none', () => {
    expect(validateBrainItem('service', { ...base, priceText: '1,500' })).toEqual({
      ok: true,
      value: {
        title: 'Diwali offer',
        description: null,
        priceNote: null,
        price: { amountMinor: 150000, currency: 'INR' },
      },
    });
    expect(validateBrainItem('service', base)).toMatchObject({ ok: true, value: { price: null } });
  });

  it('keeps a price note, and checks the name and note lengths', () => {
    expect(
      validateBrainItem('service', { ...base, priceText: '', priceNote: ' Price on request ' }),
    ).toMatchObject({ ok: true, value: { price: null, priceNote: 'Price on request' } });
    expect(
      validateBrainItem('service', { ...base, title: 'x'.repeat(101), priceNote: 'y'.repeat(101) }),
    ).toEqual({
      ok: false,
      errors: {
        title: 'Keep the name under 100 characters.',
        priceNote: 'Keep the note under 100 characters.',
      },
    });
  });

  it('refuses a bad price', () => {
    expect(validateBrainItem('service', { ...base, priceText: '1.234' })).toEqual({
      ok: false,
      errors: { price: 'Use at most 2 decimal places.' },
    });
    expect(validateBrainItem('service', { ...base, priceText: 'free' })).toEqual({
      ok: false,
      errors: { price: 'Enter a price such as 1500 or 1500.50.' },
    });
  });

  it('checks that an offer ends on or after its start', () => {
    expect(
      validateBrainItem('offer', { ...base, startsOn: '2026-11-01', endsOn: '2026-10-01' }),
    ).toEqual({
      ok: false,
      errors: { endsOn: 'The end date must be on or after the start date.' },
    });
    expect(
      validateBrainItem('offer', { ...base, startsOn: '2026-10-01', endsOn: '2026-11-01' }),
    ).toMatchObject({ ok: true, value: { startsOn: '2026-10-01', endsOn: '2026-11-01' } });
  });

  it('ignores price and dates for an audience', () => {
    expect(
      validateBrainItem('audience', { ...base, title: 'Clinics', priceText: 'bad', endsOn: 'x' }),
    ).toEqual({ ok: true, value: { title: 'Clinics', description: null } });
  });
});
