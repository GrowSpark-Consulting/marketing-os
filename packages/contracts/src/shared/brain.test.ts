import { describe, expect, it } from 'vitest';
import { jobStatusSchema } from './ai.js';
import {
  BRAIN_FIELD_KEYS,
  BRAIN_FIELDS,
  BRAIN_SCHEMA_VERSION,
  BRAIN_SECTIONS,
  brainDraftDecisionRequestSchema,
  brainSchema,
  brainWriteRequestSchema,
  CHOICE_LISTS,
  createBrainOfferRequestSchema,
  createBrainServiceRequestSchema,
  openingHoursSchema,
  updateBrainRequestSchema,
} from './brain.js';
import {
  confirmFoundItemsRequestSchema,
  createBrochureRequestSchema,
  foundItemSchema,
  foundItemValueSchema,
} from './brain-sources.js';

const DRAFT_ID = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1a';
const USER_ID = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1b';

function emptyBrain() {
  const fields: Record<string, unknown> = {};
  for (const key of BRAIN_FIELD_KEYS) {
    fields[key] = { value: null, source: null, updatedAt: null, updatedBy: null, draft: null };
  }
  return {
    schemaVersion: BRAIN_SCHEMA_VERSION,
    fields,
    pendingDraftCount: 0,
    updatedAt: '2026-12-18T10:00:00.000Z',
  };
}

describe('Brain field catalogue (D17)', () => {
  it('describes every field once, in a known section, with a value schema', () => {
    expect(BRAIN_FIELDS.map((field) => field.key)).toEqual(BRAIN_FIELD_KEYS);
    const sections = new Set(BRAIN_SECTIONS.map((section) => section.id));
    for (const field of BRAIN_FIELDS) {
      expect(sections.has(field.section)).toBe(true);
      if (field.choices !== undefined)
        expect(CHOICE_LISTS[field.choices].length).toBeGreaterThan(0);
    }
  });

  it('never offers Write with AI on names, links, contact details, testimonials, brand or scan fields', () => {
    const writable = BRAIN_FIELDS.filter((field) => field.aiWritable).map((field) => field.key);
    for (const key of writable) {
      expect(key).not.toMatch(/^(links|website|brand|contact)\./);
      expect(['profile.businessName', 'profile.testimonials']).not.toContain(key);
    }
    expect(writable).toContain('profile.description');
  });

  it('requires exactly the four onboarding answers (business name, industry, description, main goal)', () => {
    expect(
      BRAIN_FIELDS.filter((field) => field.required)
        .map((field) => field.key)
        .sort(),
    ).toEqual(
      ['goals.mainGoal', 'profile.businessName', 'profile.description', 'profile.industry'].sort(),
    );
  });
});

describe('Brain responses and edits', () => {
  it('parses an empty Brain and one with an accepted value beside a pending draft', () => {
    const brain = emptyBrain();
    brain.fields['profile.tagline'] = {
      value: 'Fresh bread daily',
      source: 'person',
      updatedAt: '2026-12-18T10:00:00.000Z',
      updatedBy: { type: 'user', userId: USER_ID, name: 'Asha' },
      draft: {
        id: DRAFT_ID,
        value: 'Bread baked every morning',
        instruction: 'shorter',
        createdAt: '2026-12-18T10:01:00.000Z',
      },
    };
    brain.pendingDraftCount = 1;
    expect(brainSchema.safeParse(brain).success).toBe(true);
  });

  it('refuses a Brain with an unknown field or a value of the wrong type (strict)', () => {
    const extra = emptyBrain();
    extra.fields['profile.secret'] = extra.fields['profile.tagline'];
    expect(brainSchema.safeParse(extra).success).toBe(false);
    const wrong = emptyBrain();
    wrong.fields['profile.industry'] = {
      ...(wrong.fields['profile.industry'] as object),
      value: 'bakery',
    };
    expect(brainSchema.safeParse(wrong).success).toBe(false);
  });

  it('PATCH takes changed fields only, null clears, read-only scan fields are refused', () => {
    expect(
      updateBrainRequestSchema.safeParse({ fields: { 'profile.tagline': null } }).success,
    ).toBe(true);
    expect(updateBrainRequestSchema.safeParse({ fields: {} }).success).toBe(false);
    const readOnly = updateBrainRequestSchema.safeParse({ fields: { 'website.metaPixel': true } });
    expect(readOnly.success).toBe(false);
    expect(readOnly.error?.issues[0]?.path).toEqual(['fields', 'website.metaPixel']);
    expect(
      updateBrainRequestSchema.safeParse({ fields: { 'links.website': 'javascript:alert(1)' } })
        .success,
    ).toBe(false);
    expect(
      updateBrainRequestSchema.safeParse({ fields: { 'contact.phone': '98400 11111' } }).success,
    ).toBe(false);
    expect(
      updateBrainRequestSchema.safeParse({ fields: { 'contact.phone': '+919840011111' } }).success,
    ).toBe(true);
  });

  it('opening hours need all seven days, times only on open days', () => {
    const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) =>
      day === 'sun'
        ? { day, closed: true, opens: null, closes: null }
        : { day, closed: false, opens: '09:00', closes: '18:30' },
    );
    expect(openingHoursSchema.safeParse({ days, note: null }).success).toBe(true);
    expect(openingHoursSchema.safeParse({ days: days.slice(1), note: null }).success).toBe(false);
    const openWithoutTimes = days.map((d, i) => (i === 0 ? { ...d, opens: null } : d));
    expect(openingHoursSchema.safeParse({ days: openWithoutTimes, note: null }).success).toBe(
      false,
    );
  });

  it('items: money in minor units, offer dates in order', () => {
    expect(
      createBrainServiceRequestSchema.safeParse({
        name: 'Haircut',
        price: { amountMinor: 50000, currency: 'INR' },
      }).success,
    ).toBe(true);
    expect(
      createBrainServiceRequestSchema.safeParse({
        name: 'Haircut',
        price: { amountMinor: 500.5, currency: 'INR' },
      }).success,
    ).toBe(false);
    expect(
      createBrainOfferRequestSchema.safeParse({
        title: 'Diwali',
        startsOn: '2026-11-10',
        endsOn: '2026-11-01',
      }).success,
    ).toBe(false);
  });

  it('drafts are decided by ID or all at once', () => {
    expect(brainDraftDecisionRequestSchema.safeParse({ all: true }).success).toBe(true);
    expect(brainDraftDecisionRequestSchema.safeParse({ fieldDrafts: [DRAFT_ID] }).success).toBe(
      true,
    );
    expect(brainDraftDecisionRequestSchema.safeParse({}).success).toBe(false);
    expect(brainDraftDecisionRequestSchema.safeParse({ all: false }).success).toBe(false);
  });

  it('Write with AI: short instruction; the job status keeps result.text and adds an optional draft', () => {
    expect(brainWriteRequestSchema.safeParse({ instruction: 'in Tamil' }).success).toBe(true);
    expect(brainWriteRequestSchema.safeParse({ instruction: 'x'.repeat(201) }).success).toBe(false);
    const job = {
      id: '42',
      name: 'brain.write',
      state: 'completed',
      attempts: 1,
      createdAt: '2026-12-18T10:00:00.000Z',
      finishedAt: '2026-12-18T10:00:05.000Z',
      failureCode: null,
      result: null,
    };
    expect(jobStatusSchema.safeParse(job).success).toBe(true);
    expect(
      jobStatusSchema.safeParse({
        ...job,
        draft: { fieldKey: 'profile.tagline', draftId: DRAFT_ID, value: 'Fresh every day' },
      }).success,
    ).toBe(true);
    expect(jobStatusSchema.safeParse({ ...job, draft: null }).success).toBe(true);
  });
});

describe('found items and brochures', () => {
  it('validates an edited value against its target', () => {
    expect(
      foundItemValueSchema({ type: 'field', key: 'contact.email' }).safeParse('A@X.COM').success,
    ).toBe(true);
    expect(
      foundItemValueSchema({ type: 'field', key: 'contact.email' }).safeParse('nope').success,
    ).toBe(false);
    expect(
      foundItemValueSchema({ type: 'item', kind: 'service' }).safeParse({ name: 'Facial' }).success,
    ).toBe(true);
  });

  it('parses a low-confidence item that starts unticked', () => {
    const item = {
      id: DRAFT_ID,
      group: 'contact',
      target: { type: 'field', key: 'contact.phone' },
      label: 'Phone',
      value: '+919840011111',
      confidence: 'low',
      source: { type: 'website', url: 'https://example.com/contact' },
      currentValue: null,
      selected: false,
    };
    expect(foundItemSchema.safeParse(item).success).toBe(true);
  });

  it('confirm refuses repeated items', () => {
    expect(
      confirmFoundItemsRequestSchema.safeParse({ items: [{ id: DRAFT_ID }, { id: DRAFT_ID }] })
        .success,
    ).toBe(false);
  });

  it('brochure upload: PDF, DOCX or TXT up to 10 MB, extension must match', () => {
    expect(
      createBrochureRequestSchema.safeParse({
        fileName: 'menu.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1000,
      }).success,
    ).toBe(true);
    const big = createBrochureRequestSchema.safeParse({
      fileName: 'menu.pdf',
      contentType: 'application/pdf',
      sizeBytes: 11 * 1024 * 1024,
    });
    expect(big.error?.issues[0]?.path).toEqual(['sizeBytes']);
    const renamed = createBrochureRequestSchema.safeParse({
      fileName: 'menu.png',
      contentType: 'application/pdf',
      sizeBytes: 1000,
    });
    expect(renamed.error?.issues[0]?.path).toEqual(['fileName']);
    expect(
      createBrochureRequestSchema.safeParse({
        fileName: 'a.html',
        contentType: 'text/html',
        sizeBytes: 10,
      }).success,
    ).toBe(false);
  });
});
