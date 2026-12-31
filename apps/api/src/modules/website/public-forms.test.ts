/** The public form endpoint's own rules, without a database: start tokens, origins, answers and the page address. */
import type { PublishedForm } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { answerProblems, originHost, pageOf, startToken, tokenIssuedAt } from './public-forms.js';

const key = Buffer.alloc(32, 1);
const business = '0193f5c8-0000-7000-8000-000000000001';
const otherBusiness = '0193f5c8-0000-7000-8000-000000000002';
const formId = '0193f5c8-0000-7000-8000-000000000003';

const form: PublishedForm = {
  id: formId,
  name: 'Book',
  fields: [
    { id: 'name', label: 'Name', type: 'text', required: true, contactField: 'name' },
    { id: 'phone', label: 'Phone', type: 'phone', required: true, contactField: 'phone' },
    { id: 'mail', label: 'Email', type: 'email', required: false, contactField: 'email' },
    { id: 'size', label: 'People', type: 'number', required: false, contactField: null },
    { id: 'day', label: 'Day', type: 'date', required: false, contactField: null },
    {
      id: 'time',
      label: 'Time',
      type: 'choice',
      required: false,
      options: ['Morning', 'Evening'],
      contactField: null,
    },
  ],
  consents: [],
  submitLabel: 'Send',
  successMessage: 'Thanks',
  continueOnWhatsapp: null,
};

describe('start tokens', () => {
  it('are ours, for one business and form', () => {
    const token = startToken(key, business, formId, 1_700_000_000_000);
    expect(tokenIssuedAt(key, token, business, formId)).toBe(1_700_000_000_000);
    expect(tokenIssuedAt(key, token, otherBusiness, formId)).toBeNull();
    expect(tokenIssuedAt(Buffer.alloc(32, 2), token, business, formId)).toBeNull();
    const [version, , signature] = token.split('.');
    expect(
      tokenIssuedAt(key, `${version}.1600000000000.${signature}`, business, formId),
    ).toBeNull();
    expect(tokenIssuedAt(key, 'v1.1.x', business, formId)).toBeNull();
    expect(tokenIssuedAt(key, `${token}.more`, business, formId)).toBeNull();
  });
});

describe('origins', () => {
  it('takes https origins, and http only for local hosts', () => {
    expect(originHost('https://www.example.com')).toBe('www.example.com');
    expect(originHost('http://shop.sites.localhost:3100')).toBe('shop.sites.localhost:3100');
    expect(originHost('http://www.example.com')).toBeNull();
    expect(originHost('https://www.example.com/page')).toBeNull();
    expect(originHost('null')).toBeNull();
    expect(originHost(undefined)).toBeNull();
  });
});

describe('answers', () => {
  it('accepts answers that fit the form', () => {
    expect(
      answerProblems(form, {
        name: 'Asha',
        phone: '+91 98400 12345',
        mail: 'asha@example.com',
        size: '4',
        day: '2027-01-15',
        time: 'Evening',
      }),
    ).toEqual({});
  });

  it('names each wrong, missing or unknown answer', () => {
    expect(
      answerProblems(form, {
        name: 'Two\nlines',
        mail: 'not mail',
        size: 'four',
        day: '15/01/2027',
        time: 'Night',
        other: 'x',
      }),
    ).toEqual({
      name: 'Please keep this to one short line.',
      phone: 'Please fill this in.',
      mail: 'Please enter an email address.',
      size: 'Please enter a number.',
      day: 'Please enter a date.',
      time: 'Please choose one of the options.',
      other: 'This question is not on the form.',
    });
  });
});

describe('the page address', () => {
  it('keeps only the path and the utm tags', () => {
    expect(
      pageOf(
        'https://www.example.com/offers/spa?utm_source=fb&utm_medium=&gclid=1&email=a@b.c#top',
      ),
    ).toEqual({
      path: '/offers/spa',
      utm: { source: 'fb', medium: null, campaign: null, content: null, term: null },
    });
    expect(pageOf('javascript:alert(1)')).toBeNull();
    expect(pageOf('not a url')).toBeNull();
  });
});
