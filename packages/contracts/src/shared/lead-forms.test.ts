import { describe, expect, it } from 'vitest';
import { leadReceivedEventSchema } from './events.js';
import { createLeadFormRequestSchema, leadSchema, listLeadsQuerySchema } from './lead-forms.js';

const valid = {
  pageId: '01950000-0000-7000-8000-000000000001',
  name: 'Free consultation',
  questions: [{ type: 'full_name' }, { type: 'phone' }, { type: 'city' }],
  privacyPolicy: { url: 'https://sunrise.example/privacy' },
  thankYou: { title: 'Thanks! We will call you soon.' },
};

describe('createLeadFormRequestSchema', () => {
  it('accepts a minimal form and fills the defaults', () => {
    const parsed = createLeadFormRequestSchema.parse(valid);
    expect(parsed.locale).toBe('en_US');
    expect(parsed.thankYou.button).toBe('none');
  });

  it('needs a phone or an email question', () => {
    const result = createLeadFormRequestSchema.safeParse({
      ...valid,
      questions: [{ type: 'full_name' }, { type: 'city' }],
    });
    expect(result.success).toBe(false);
  });

  it('refuses a standard question twice', () => {
    const result = createLeadFormRequestSchema.safeParse({
      ...valid,
      questions: [{ type: 'phone' }, { type: 'phone' }],
    });
    expect(result.success).toBe(false);
  });

  it('needs an https privacy policy address', () => {
    expect(
      createLeadFormRequestSchema.safeParse({
        ...valid,
        privacyPolicy: { url: 'http://sunrise.example/privacy' },
      }).success,
    ).toBe(false);
    expect(
      createLeadFormRequestSchema.safeParse({ ...valid, privacyPolicy: undefined }).success,
    ).toBe(false);
  });

  it('needs the website for a "view website" button and a phone for "call us"', () => {
    expect(
      createLeadFormRequestSchema.safeParse({
        ...valid,
        thankYou: { title: 'Thanks', button: 'view_website' },
      }).success,
    ).toBe(false);
    expect(
      createLeadFormRequestSchema.safeParse({
        ...valid,
        thankYou: { title: 'Thanks', button: 'call_business', phone: '+919840012345' },
      }).success,
    ).toBe(true);
  });

  it('consent needs at least one channel with its wording', () => {
    expect(createLeadFormRequestSchema.safeParse({ ...valid, consent: {} }).success).toBe(false);
    expect(
      createLeadFormRequestSchema.safeParse({
        ...valid,
        consent: { whatsapp: { text: 'Yes, send me offers on WhatsApp.' } },
      }).success,
    ).toBe(true);
  });

  it('custom questions take 2–10 options', () => {
    expect(
      createLeadFormRequestSchema.safeParse({
        ...valid,
        questions: [...valid.questions, { type: 'custom', label: 'Service?', options: ['One'] }],
      }).success,
    ).toBe(false);
  });
});

describe('leads', () => {
  it('a lead with its answers removed after 30 days parses', () => {
    expect(
      leadSchema.safeParse({
        id: '01950000-0000-7000-8000-000000000002',
        metaLeadId: '1234567890',
        submittedAt: '2026-12-26T10:00:00.000Z',
        receivedAt: '2026-12-26T10:00:02.000Z',
        via: 'webhook',
        contactOutcome: 'no_contact',
        contact: null,
        form: { id: null, metaFormId: '555', name: null },
        pageExternalId: '777',
        source: { metaCampaignId: null, metaAdsetId: null, metaAdId: null, isOrganic: true },
        consentGiven: { whatsapp: false, email: false },
        answers: null,
        answersKeptUntil: null,
      }).success,
    ).toBe(true);
  });

  it('list filters: dates are UTC without an offset', () => {
    expect(listLeadsQuerySchema.safeParse({ from: '2026-12-01T00:00:00+05:30' }).success).toBe(
      false,
    );
    expect(listLeadsQuerySchema.parse({}).limit).toBe(20);
  });
});

describe('lead.received', () => {
  const event = {
    id: '01950000-0000-7000-8000-000000000010',
    type: 'lead.received',
    version: 1,
    businessId: '01950000-0000-7000-8000-000000000011',
    occurredAt: '2026-12-26T10:00:02.000Z',
    source: 'meta_lead_ad',
    entityId: '01950000-0000-7000-8000-000000000002',
    data: {
      leadId: '01950000-0000-7000-8000-000000000002',
      contactId: '01950000-0000-7000-8000-000000000003',
      contactOutcome: 'created',
      hasPhone: true,
      hasEmail: false,
      consentGiven: { whatsapp: true, email: false },
      meta: {
        formId: null,
        metaFormId: '555',
        metaPageId: '777',
        metaAdId: '1',
        metaAdsetId: '2',
        metaCampaignId: '3',
        isOrganic: false,
        via: 'webhook',
      },
    },
  };

  it('parses the version 1 envelope', () => {
    expect(leadReceivedEventSchema.parse(event).data.contactOutcome).toBe('created');
  });

  it('refuses extra fields (no personal data can slip in)', () => {
    expect(
      leadReceivedEventSchema.safeParse({ ...event, data: { ...event.data, phone: '+91…' } })
        .success,
    ).toBe(false);
  });
});
