/** The builder's rules: to the contract and back, what is missing, and in words (D35). */
import { segmentRulesSchema, type SegmentRule, type SegmentRules } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  describeRules,
  newRule,
  toDraft,
  toRule,
  toRules,
  withField,
  type DraftRule,
  type Names,
} from './model';

const id = (n: number) => `01942f00-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const at = '2026-12-01T00:00:00.000Z';
const field = (n: number, label: string, type: Names['fields'][number]['type']) => ({
  ...{ id: id(n), label, type, position: n, createdAt: at, updatedAt: at },
  choices: type === 'single_choice' ? [{ id: id(20), label: 'Morning' }] : [],
});
const NAMES: Names = {
  tags: [
    { id: id(1), name: 'VIP' },
    { id: id(2), name: 'Braces' },
  ],
  campaigns: [{ id: id(3), name: 'Diwali offer' }],
  fields: [
    field(11, 'Notes', 'text'),
    field(12, 'Visits', 'number'),
    field(13, 'Renewal', 'date'),
    field(14, 'Preferred time', 'single_choice'),
  ],
};
const custom = (n: number, type: string, condition: object) =>
  ({ field: 'custom_field', fieldId: id(n), type, condition }) as SegmentRule;
const words = (rules: SegmentRules) => describeRules(rules, NAMES, 'en-IN');
const all = (...items: SegmentRules['items']): SegmentRules => ({ match: 'all', items });

const EVERY: [SegmentRule, string][] = [
  [{ field: 'city', op: 'is', values: ['Chennai', 'Pune'] }, 'City is any of Chennai, Pune'],
  [{ field: 'city', op: 'is_not', values: ['Pune'] }, 'City is not Pune'],
  [{ field: 'tag', op: 'all', tagIds: [id(1), id(2)] }, 'Tag has all of VIP, Braces'],
  [{ field: 'tag', op: 'none', tagIds: [id(9)] }, 'Tag is not no longer there'],
  [{ field: 'source', op: 'is', values: ['form'] }, 'How they were added is Website form'],
  [{ field: 'lead_status', op: 'is_not', values: ['lost'] }, 'Lead status is not Lost'],
  [
    { field: 'touch_source', touch: 'first', op: 'is', values: ['meta_lead_ad'] },
    'Where they came from (first time) is Facebook and Instagram ads',
  ],
  [
    { field: 'touch_campaign', touch: 'last', op: 'is', campaignIds: [id(3)] },
    'Ad campaign is Diwali offer',
  ],
  [
    { field: 'touch_date', touch: 'last', when: { op: 'this_month' } },
    'When they got in touch: this month',
  ],
  [
    { field: 'last_activity', when: { op: 'not_within', amount: 60, unit: 'days' } },
    'Last activity: longer ago than 60 days',
  ],
  [
    { field: 'created', when: { op: 'between', from: '2026-12-01', to: '2026-12-31' } },
    'Date added: between 1 Dec 2026 and 31 Dec 2026',
  ],
  [
    { field: 'customer_since', when: { op: 'within', amount: 1, unit: 'days' } },
    'Became a customer: in the last 1 day',
  ],
  [
    { field: 'consent', channel: 'email', op: 'is', values: ['granted'] },
    'Permission for messages (email) is Gave permission',
  ],
  [custom(11, 'text', { op: 'contains', value: 'garden, big' }), 'Notes contains garden, big'],
  [custom(12, 'number', { op: 'between', min: 2, max: 5.5 }), 'Visits: between 2 and 5.5'],
  [custom(12, 'number', { op: 'is', value: 0 }), 'Visits is 0'],
  [custom(13, 'date', { op: 'between', to: '2027-01-31' }), 'Renewal: up to 31 Jan 2027'],
  [custom(14, 'single_choice', { op: 'is', values: [id(20)] }), 'Preferred time is Morning'],
  [custom(14, 'single_choice', { op: 'is_not_set' }), 'Preferred time is empty'],
];

describe('to the builder and back', () => {
  it.each(EVERY)('%j', (rule, sentence) => {
    const rules = segmentRulesSchema.parse(all(rule));
    expect(toRules(toDraft(rules), NAMES)).toMatchObject({ rules });
    expect(words(rules)).toBe(sentence);
  });

  it('keeps groups, and puts brackets where they matter', () => {
    const [city, , , , source, status] = EVERY.map(([rule]) => rule);
    if (!city || !source || !status) throw new Error('missing');
    const rules = all(status, { match: 'any', items: [city, source] });
    expect(toRules(toDraft(rules), NAMES).rules).toEqual(rules);
    expect(words(rules)).toBe(
      'Lead status is not Lost and (City is any of Chennai, Pune or How they were added is Website form)',
    );
  });
});

describe('what is missing', () => {
  const rule = (what: string, part: Partial<DraftRule> = {}): DraftRule => ({
    ...withField(newRule(), what, NAMES),
    ...part,
  });
  it.each([
    [newRule(), 'Choose what to look at.'],
    [rule('city', { text: ' , ' }), 'Type at least one city.'],
    [rule('tag'), 'Choose at least one.'],
    [rule('created', { amount: '0' }), 'Enter a whole number from 1 to 3650.'],
    [rule('created', { amount: '1.5' }), 'Enter a whole number from 1 to 3650.'],
    [rule('created', { op: 'between' }), 'Choose at least one day.'],
    [
      rule('created', { op: 'between', from: '2026-12-02', to: '2026-12-01' }),
      'The first day must not be after the last.',
    ],
    [rule(`custom:${id(11)}`), 'Type a text.'],
    [rule(`custom:${id(12)}`, { text: 'many' }), 'Enter a number.'],
    [
      rule(`custom:${id(12)}`, { op: 'between', from: '10', to: '9' }),
      'The first number must not be above the second.',
    ],
    [
      { ...newRule(), what: `custom:${id(99)}`, op: 'is' },
      'This custom field no longer exists. Choose another one, or remove this rule.',
    ],
  ])('%#: %s', (draft, problem) => {
    expect(toRule(draft, NAMES)).toEqual({ problem });
  });

  it('gives no rules while anything is missing, and says where', () => {
    const good = rule('city', { text: 'Pune' });
    const group = { key: 'g', match: 'any' as const, rules: [good, rule('tag')] };
    const built = toRules({ match: 'all', items: [good, group] }, NAMES);
    expect(built.rules).toBeNull();
    expect([...built.problems.values()]).toEqual(['Choose at least one.']);
    expect(built.keyAt.get('rules.items.1.items.1')).toBe(group.rules[1]?.key);
    expect(toRules({ match: 'all', items: [] }, NAMES).rules).toBeNull();
    const empty = toRules({ match: 'all', items: [{ ...group, rules: [] }] }, NAMES);
    expect(empty.problems.get('g')).toMatch(/remove this group/);
  });

  it('another field leaves nothing of the one before', () => {
    const before = rule('tag', { values: [id(1)] });
    expect(withField(before, 'city', NAMES)).toEqual({
      ...newRule(),
      ...{ key: before.key, what: 'city', op: 'is' },
    });
  });
});
