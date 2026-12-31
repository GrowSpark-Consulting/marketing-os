/**
 * A segment from a plain sentence (V1 plan 3.3; D35, D47): "leads from Meta this month who haven't been contacted" becomes the
 * rules of the segment builder (task `contacts.segment_suggest`, light).
 *
 * The model sees the sentence and the names of the business's own tags, custom fields and campaigns, never a contact. It answers
 * with short codes (T1, F1, C1), not IDs, and what comes back is checked: a code it was not given, a place the sentence does not
 * name, or a rule the contract would refuse makes the answer unusable. It fills a form a person checks and saves.
 *
 * Null when the answer does not fit twice; AI errors (paused, outage, rate limit) are thrown.
 */
import {
  CONTACT_SOURCES,
  LEAD_STATUSES,
  SEGMENT_LIMITS,
  segmentRulesSchema,
  TOUCH_SOURCES,
  type SegmentRules,
} from '@marketing-os/contracts';
import { z } from 'zod';
import { quoted, UNTRUSTED_RULES } from './brain-draft.js';
import { askTwice, oneLine, type JsonAi } from './campaign-ai.js';
import type { JsonOutputSchema } from './provider.js';

export const SEGMENT_SUGGEST_AI_TASK = 'contacts.segment_suggest';

const WHY_MAX = 300;
const LEFT_OUT = { items: 5, chars: 200 };

export interface SuggestSegmentInput {
  sentence: string;
  /** Today in the business's timezone, `2026-12-31`. */
  today: string;
  tags: readonly { id: string; name: string }[];
  campaigns: readonly { id: string; name: string }[];
  fields: readonly {
    id: string;
    label: string;
    type: 'text' | 'number' | 'date' | 'single_choice';
    choices: readonly { id: string; label: string }[];
  }[];
}

export interface SegmentIdea {
  suggestion: { name: string; rules: SegmentRules; why: string } | null;
  leftOut: string[];
}

const FIELDS = [
  'city',
  'tag',
  'source',
  'lead_status',
  'touch_source',
  'touch_campaign',
  'touch_date',
  'last_activity',
  'created',
  'customer_since',
  'consent',
  'custom_field',
] as const;
const OPS = [
  'is',
  'is_not',
  'any',
  'all',
  'none',
  'within',
  'not_within',
  'this_month',
  'between',
  'contains',
  'is_set',
  'is_not_set',
] as const;
const MATCH = ['all', 'any'] as const;

const line = (max: number) => z.string().transform(oneLine).pipe(z.string().max(max));
const ruleAnswer = z.object({
  field: z.enum(FIELDS),
  op: z.enum(OPS),
  touch: z.enum(['first', 'last']),
  channel: z.enum(['whatsapp', 'email']),
  custom_field: z.string(),
  values: z.array(z.string().transform(oneLine)),
  amount: z.int(),
  unit: z.enum(['hours', 'days']),
  from: z.string(),
  to: z.string(),
});
type RuleAnswer = z.infer<typeof ruleAnswer>;
const answerSchema = z.object({
  name: line(SEGMENT_LIMITS.nameMax),
  why: line(WHY_MAX),
  match: z.enum(MATCH),
  groups: z.array(z.object({ match: z.enum(MATCH), rules: z.array(ruleAnswer) })),
  left_out: z.array(line(LEFT_OUT.chars)),
});

const strings = { type: 'array', items: { type: 'string' } };
const matchJson = { type: 'string', enum: [...MATCH] };
const object = (properties: Record<string, unknown>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const schema: JsonOutputSchema = {
  name: 'segment_rules',
  schema: object({
    name: { type: 'string' },
    why: { type: 'string' },
    match: matchJson,
    groups: {
      type: 'array',
      items: object({
        match: matchJson,
        rules: {
          type: 'array',
          items: object({
            field: { type: 'string', enum: [...FIELDS] },
            op: { type: 'string', enum: [...OPS] },
            touch: { type: 'string', enum: ['first', 'last'] },
            channel: { type: 'string', enum: ['whatsapp', 'email'] },
            custom_field: { type: 'string' },
            values: strings,
            amount: { type: 'integer' },
            unit: { type: 'string', enum: ['hours', 'days'] },
            from: { type: 'string' },
            to: { type: 'string' },
          }),
        },
      }),
    },
    left_out: strings,
  }),
};

const RULES = [
  'You turn one sentence of a small business owner into the rules of a contact list.',
  'Use only what the sentence asks for. Never add a rule it does not ask for.',
  'groups: rules that belong together; match "all" means every one must be true, "any" at least one. The outer match joins the',
  'groups. Put a rule that stands alone in a group of its own.',
  'Fields and their ops:',
  'city (is, is_not; values exactly as the sentence writes them).',
  'tag (any, all, none; values are the codes T1, T2, …).',
  `source (is, is_not; how the contact was first added; values: ${CONTACT_SOURCES.join(', ')}).`,
  `lead_status (is, is_not; values: ${LEAD_STATUSES.join(', ')}). "Not contacted yet" is lead_status is new.`,
  `touch_source (is, is_not; values: ${TOUCH_SOURCES.join(', ')}). "From Meta", Facebook or Instagram ads is meta_lead_ad.`,
  'touch_campaign (is, is_not; values are the codes C1, C2, …). touch_date (a time).',
  'For these three, touch says which visit counts: "last" unless the sentence speaks of the first time. A source and a time that',
  'belong together use the same touch and stand in one group with match "all".',
  'last_activity (within, not_within only), created (a time: when the contact was added), customer_since (a time: when they became a',
  'customer).',
  'A time is one of: within or not_within with amount and unit ("in the last 30 days", "not in the last 48 hours"), this_month, or',
  'between with from and to as YYYY-MM-DD, either of them empty when open.',
  'consent (is, is_not; channel; values: granted, withdrawn, none). Only when the sentence speaks of permission to send messages.',
  'custom_field (custom_field is the code F1, F2, …). Text: is, is_not, contains with one value. Number: is, is_not with one value,',
  'or between with from and to as numbers. Date: between. Choice: is, is_not with codes such as F1.1. Every type: is_set, is_not_set.',
  'Give every key of a rule; what does not apply: touch "last", channel "whatsapp", custom_field "", values [], amount 0, unit "days",',
  'from "", to "".',
  'name: a few words for the list. why: one or two short sentences in plain English that say how you read the sentence, with any number',
  'you had to choose. No codes in name or why.',
  'left_out: parts of the sentence that no field covers, in its own words; empty when everything is covered. When nothing is covered,',
  'give no groups.',
  UNTRUSTED_RULES,
].join(' ');

const code = (letter: string, index: number) => `${letter}${String(index + 1)}`;

function namesBlock({ today, tags, campaigns, fields }: SuggestSegmentInput): string {
  const list = (title: string, lines: string[]) => [
    `${title}:${lines.length === 0 ? ' none' : ''}`,
    ...lines,
  ];
  return [
    `Today: ${today}`,
    ...list(
      'Tags',
      tags.map(({ name }, i) => `${code('T', i)}: ${oneLine(name)}`),
    ),
    ...list(
      'Campaigns',
      campaigns.map(({ name }, i) => `${code('C', i)}: ${oneLine(name)}`),
    ),
    ...list(
      'Custom fields',
      fields.map(({ label, type, choices }, i) => {
        const own = choices.map((c, j) => `${code('F', i)}.${String(j + 1)} = ${oneLine(c.label)}`);
        const kind = type === 'single_choice' ? 'choice' : type;
        return `${code('F', i)} (${kind}): ${oneLine(label)}${own.length === 0 ? '' : `; ${own.join(', ')}`}`;
      }),
    ),
  ].join('\n');
}

/** One rule in the contract's shape, still unchecked; null when it names something it was not given. */
function ruleOf(rule: RuleAnswer, input: SuggestSegmentInput): object | null {
  const { field, op, touch, values } = rule;
  const ids = (known: readonly { id: string }[], prefix: string): string[] | null => {
    const byCode = new Map(known.map(({ id }, i) => [`${prefix}${String(i + 1)}`, id]));
    const found = values.map((value) => byCode.get(value));
    return found.every((id) => id !== undefined) ? [...new Set(found)] : null;
  };
  const unique = [...new Set(values)];
  const days = {
    op: 'between',
    ...(rule.from === '' ? {} : { from: rule.from }),
    ...(rule.to === '' ? {} : { to: rule.to }),
  };
  const when =
    op === 'between'
      ? days
      : op === 'this_month'
        ? { op }
        : { op, amount: rule.amount, unit: rule.unit };

  switch (field) {
    case 'city': {
      const said = oneLine(input.sentence).toLocaleLowerCase();
      return unique.every((city) => said.includes(city.toLocaleLowerCase()))
        ? { field, op, values: unique }
        : null;
    }
    case 'tag': {
      const tagIds = ids(input.tags, 'T');
      return tagIds && { field, op, tagIds };
    }
    case 'touch_campaign': {
      const campaignIds = ids(input.campaigns, 'C');
      return campaignIds && { field, touch, op, campaignIds };
    }
    case 'source':
    case 'lead_status':
      return { field, op, values: unique };
    case 'touch_source':
      return { field, touch, op, values: unique };
    case 'consent':
      return { field, channel: rule.channel, op, values: unique };
    case 'touch_date':
      return { field, touch, when };
    case 'last_activity':
    case 'created':
    case 'customer_since':
      return { field, when };
    case 'custom_field':
      break;
  }

  const index = input.fields.findIndex((_, i) => code('F', i) === rule.custom_field);
  const custom = input.fields[index];
  if (custom === undefined) return null;
  const { type } = custom;
  const base = { field, fieldId: custom.id, type };
  if (op === 'is_set' || op === 'is_not_set') return { ...base, condition: { op } };
  if (type === 'single_choice') {
    const choices = ids(custom.choices, `${rule.custom_field}.`);
    return choices && { ...base, condition: { op, values: choices } };
  }
  if (type === 'date') return { ...base, condition: days };
  const [value = ''] = values;
  if (type === 'text') return { ...base, condition: { op, value } };
  const number = (text: string) => (text.trim() === '' ? Number.NaN : Number(text));
  if (op !== 'between') return { ...base, condition: { op, value: number(value) } };
  return {
    ...base,
    condition: {
      op,
      ...(rule.from === '' ? {} : { min: number(rule.from) }),
      ...(rule.to === '' ? {} : { max: number(rule.to) }),
    },
  };
}

/** The usable answer; null when any part of it breaks a rule. A rule is never dropped: that would find other people. */
export function readSegmentIdea(json: unknown, input: SuggestSegmentInput): SegmentIdea | null {
  const parsed = answerSchema.safeParse(json);
  if (!parsed.success) return null;
  const { name, why, match, groups, left_out: left } = parsed.data;
  const leftOut = left.filter((part) => part !== '').slice(0, LEFT_OUT.items);
  const mapped = groups
    .filter((group) => group.rules.length > 0)
    .map((group) => ({ match: group.match, items: group.rules.map((r) => ruleOf(r, input)) }));
  const [only] = mapped;
  if (only === undefined) return { suggestion: null, leftOut };
  const rules = segmentRulesSchema.safeParse(
    mapped.length === 1
      ? only
      : {
          match,
          // One rule, or a group that is joined like the outer one, needs no brackets.
          items: mapped.flatMap((group) =>
            group.items.length === 1 || group.match === match ? group.items : [group],
          ),
        },
  );
  if (!rules.success || name === '' || why === '') return null;
  return { suggestion: { name, rules: rules.data, why }, leftOut };
}

export async function suggestSegment(
  ai: JsonAi,
  input: SuggestSegmentInput,
): Promise<(SegmentIdea & { credits: number }) | null> {
  const answer = await askTwice(
    ai,
    SEGMENT_SUGGEST_AI_TASK,
    {
      rules: RULES,
      input: `${quoted('NAMES', namesBlock(input))}\n\n${quoted('SENTENCE', input.sentence)}`,
      schema,
      maxOutputTokens: 1500,
    },
    (json) => readSegmentIdea(json, input),
  );
  return answer === null ? null : { ...answer.value, credits: answer.credits };
}
