/** The public form endpoint's own rules, without a database: start tokens, origins, answers and the page address. */
import type { PublishedForm } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import type { Request } from 'express';
import type { RateLimitStore } from '../../auth/rate-limit.js';
import {
  PUBLIC_FORM_LIMITS,
  answerProblems,
  originHost,
  overLimit,
  pageOf,
  startToken,
  tokenIssuedAt,
} from './public-forms.js';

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

describe('limits under a burst', () => {
  const memoryStore = (): RateLimitStore => {
    const counts = new Map<string, number>();
    return {
      hit: (key) => {
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return Promise.resolve({ count, resetMs: 30_000 });
      },
    };
  };
  const fromIp = (ip: string) => ({ ip, log: { warn: () => undefined } }) as unknown as Request;

  it('lets 5 a minute through from one address, then refuses with the time to wait', async () => {
    const store = memoryStore();
    const results = [];
    for (let i = 0; i < 8; i += 1) {
      results.push(await overLimit(store, fromIp('203.0.113.1'), formId, PUBLIC_FORM_LIMITS));
    }
    expect(results).toEqual([null, null, null, null, null, 30_000, 30_000, 30_000]);
    expect(await overLimit(store, fromIp('203.0.113.2'), formId, PUBLIC_FORM_LIMITS)).toBeNull();
  });

  it('refuses the 61st in a minute to one form, from any address', async () => {
    const store = memoryStore();
    const results = [];
    for (let i = 0; i < 61; i += 1) {
      results.push(
        await overLimit(store, fromIp(`198.51.100.${String(i)}`), formId, PUBLIC_FORM_LIMITS),
      );
    }
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(results.at(-1)).toBe(30_000);
  });

  it('lets forms through when the limit store is down', async () => {
    const down: RateLimitStore = { hit: () => Promise.reject(new Error('redis down')) };
    expect(await overLimit(down, fromIp('203.0.113.1'), formId, PUBLIC_FORM_LIMITS)).toBeNull();
  });
});
