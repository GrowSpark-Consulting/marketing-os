import { createLeadFormRequestSchema } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  emptyLeadForm,
  leadFormErrors,
  localeLabel,
  move,
  toCreateLeadFormBody,
  type LeadFormDraft,
} from './lead-form-model';

const PAGE = '01950000-0000-7000-8000-000000002001';
const draft = (part: Partial<LeadFormDraft> = {}): LeadFormDraft => ({
  ...emptyLeadForm({ pageId: PAGE, privacyUrl: '', businessName: 'Asha Dental' }),
  name: 'Check-up',
  thankYouTitle: 'Thank you',
  ...part,
});

describe('lead form draft', () => {
  it('becomes a request the contract accepts, without empty optional fields', () => {
    const body = toCreateLeadFormBody(draft());
    expect(createLeadFormRequestSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({
      pageId: PAGE,
      name: 'Check-up',
      locale: 'en_US',
      questions: [{ type: 'full_name' }, { type: 'phone' }],
      thankYou: { title: 'Thank you', button: 'none' },
    });
  });

  it('starts with both consent boxes off, and the approved words ready', () => {
    const { whatsapp, email } = draft();
    expect(whatsapp).toEqual({
      on: false,
      text: 'Yes, Asha Dental may send me updates and offers on WhatsApp. I can stop anytime by replying STOP.',
    });
    expect(email).toEqual({
      on: false,
      text: 'Yes, Asha Dental may email me updates and offers. I can unsubscribe anytime.',
    });
  });

  it('sends consent only for the boxes that are on, with the exact words', () => {
    const body = toCreateLeadFormBody(
      draft({
        whatsapp: { on: true, text: 'Send me offers on WhatsApp' },
        email: { on: false, text: 'Not sent' },
      }),
    );
    expect(body.consent).toEqual({ whatsapp: { text: 'Send me offers on WhatsApp' } });
  });

  it('sends a list’s answers one per line and a phone number without spaces', () => {
    const body = toCreateLeadFormBody(
      draft({
        questions: [
          { id: 'phone', type: 'phone' },
          {
            id: 'custom-1',
            type: 'custom',
            label: 'When?',
            answer: 'choice',
            options: 'Morning\n\n Evening ',
            customFieldId: '',
          },
        ],
        button: 'call_business',
        phone: '+91 98765 43210',
      }),
    );
    expect(body.questions[1]).toEqual({
      type: 'custom',
      label: 'When?',
      options: ['Morning', 'Evening'],
    });
    expect(body.thankYou).toMatchObject({ button: 'call_business', phone: '+919876543210' });
  });

  it('puts each problem on its field', () => {
    const errors = leadFormErrors(
      draft({
        name: '',
        questions: [
          { id: 'full_name', type: 'full_name' },
          {
            id: 'custom-1',
            type: 'custom',
            label: '',
            answer: 'choice',
            options: 'Only one',
            customFieldId: '',
          },
        ],
        whatsapp: { on: true, text: '' },
        privacyUrl: 'http://example.com',
        button: 'view_website',
      }),
    );
    expect(Object.keys(errors).sort()).toEqual(
      [
        'consent.whatsapp.text',
        'name',
        'privacyPolicy.url',
        'questions',
        'questions.1.label',
        'questions.1.options',
        'thankYou.websiteUrl',
      ].sort(),
    );
    expect(errors.questions).toBe('Ask for a phone number or an email');
  });

  it('moves a question by one and stops at the ends', () => {
    expect(move(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(move(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(move(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });

  it('names Meta’s languages', () => {
    expect(localeLabel('hi_IN')).toContain('Hindi');
    expect(localeLabel('es_LA')).toBe('Spanish (Latin America)');
  });
});
