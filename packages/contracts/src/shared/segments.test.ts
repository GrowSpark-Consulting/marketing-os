import { describe, expect, it } from 'vitest';
import { channelContactSchema } from './contact-channels.js';
import {
  createSegmentRequestSchema,
  SEGMENT_LIMITS,
  segmentRulesSchema,
  updateSegmentRequestSchema,
} from './segments.js';

const id = '0198c0de-0000-7000-8000-000000000001';
const city = { field: 'city', op: 'is', values: ['Chennai'] };
const ok = (rules: unknown) => segmentRulesSchema.safeParse(rules).success;
const all = (...items: unknown[]) => ({ match: 'all', items });

describe('segment rules', () => {
  it('takes every kind of rule, and one level of groups', () => {
    const when = { op: 'within', amount: 30, unit: 'days' };
    expect(
      ok(
        all(
          city,
          { field: 'tag', op: 'none', tagIds: [id] },
          { field: 'source', op: 'is_not', values: ['import'] },
          { field: 'lead_status', op: 'is', values: ['new', 'contacted'] },
          { field: 'touch_source', touch: 'first', op: 'is', values: ['meta_lead_ad'] },
          { field: 'touch_campaign', touch: 'last', op: 'is', campaignIds: [id] },
          { field: 'touch_date', touch: 'last', when: { op: 'this_month' } },
          { field: 'last_activity', when: { op: 'not_within', amount: 60, unit: 'days' } },
          { field: 'created', when: { op: 'between', from: '2026-12-01' } },
          { field: 'customer_since', when },
          { field: 'consent', channel: 'whatsapp', op: 'is', values: ['granted'] },
          {
            match: 'any',
            items: [
              {
                field: 'custom_field',
                fieldId: id,
                type: 'text',
                condition: { op: 'contains', value: 'a' },
              },
              {
                field: 'custom_field',
                fieldId: id,
                type: 'number',
                condition: { op: 'between', min: 1, max: 2 },
              },
              {
                field: 'custom_field',
                fieldId: id,
                type: 'date',
                condition: { op: 'between', to: '2026-12-31' },
              },
              {
                field: 'custom_field',
                fieldId: id,
                type: 'single_choice',
                condition: { op: 'is_set' },
              },
            ],
          },
        ),
      ),
    ).toBe(true);
  });

  it.each([
    ['no rules', all()],
    ['an empty group', all({ match: 'any', items: [] })],
    ['a group in a group in a group', all({ match: 'any', items: [all(city)] })],
    ['another operator', { match: 'not', items: [city] }],
    ['an unknown field', all({ field: 'businessId', op: 'is', values: [id] })],
    ['a query in a value', all({ ...city, values: [{ contains: '' }] })],
    ['an extra key', all({ ...city, OR: [{}] })],
    ['a tag that is not an ID', all({ field: 'tag', op: 'any', tagIds: ['x'] })],
    ['an operator of another type', all({ field: 'tag', op: 'is', tagIds: [id] })],
    ['days backwards', all({ field: 'created', when: { op: 'within', amount: -1, unit: 'days' } })],
    ['no day at all', all({ field: 'created', when: { op: 'between' } })],
    [
      'days in the wrong order',
      all({ field: 'created', when: { op: 'between', from: '2026-12-02', to: '2026-12-01' } }),
    ],
    [
      'a condition of another type',
      all({
        field: 'custom_field',
        fieldId: id,
        type: 'number',
        condition: { op: 'contains', value: '1' },
      }),
    ],
    [
      'too many rules',
      all(
        ...Array.from({ length: 3 }, () => ({
          match: 'any',
          items: Array.from({ length: SEGMENT_LIMITS.itemsPerGroup }, () => city),
        })),
      ),
    ],
  ])('refuses %s', (_name, rules) => {
    expect(ok(rules)).toBe(false);
  });

  it('a request has a name and rules, and nothing about the business', () => {
    const body = { name: ' Chennai ', rules: all(city) };
    expect(createSegmentRequestSchema.parse(body).name).toBe('Chennai');
    expect(createSegmentRequestSchema.safeParse({ ...body, businessId: id }).success).toBe(false);
    expect(updateSegmentRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('a contact from a channel', () => {
  const input = {
    channel: 'whatsapp',
    identifiers: { phone: '919840012345' },
    source: 'whatsapp',
    touch: { ref: 'conversation:1', occurredAt: '2026-12-28T10:00:00.000Z' },
  };
  it.each([
    ['as received', {}, true],
    ['typed in by a teammate', { channel: 'manual' }, true],
    ['no phone and no email', { identifiers: { phone: ' ' } }, false],
    ['another source than the channel', { source: 'email' }, false],
    ['a business', { businessId: id }, false],
    ['consent without wording', { consents: [{ channel: 'whatsapp', wording: ' ' }] }, false],
  ])('%s', (_name, more, valid) => {
    expect(channelContactSchema.safeParse({ ...input, ...more }).success).toBe(valid);
  });
});
