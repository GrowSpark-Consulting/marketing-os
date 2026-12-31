/**
 * The segment builder's rules as a person edits them, and to and from the contract (shared/segments.ts; D35). A rule on screen may
 * be half finished; `toRules` says what is missing. Every sentence about a rule is made here too, for the list and the builder.
 */
import {
  CONTACT_SOURCES,
  LEAD_STATUSES,
  SEGMENT_LIMITS,
  segmentRuleSchema,
  TOUCH_SOURCES,
  type ContactSource,
  type CustomField,
  type LeadStatus,
  type SegmentDateCondition,
  type SegmentRule,
  type SegmentRules,
  type TouchSource,
} from '@marketing-os/contracts';
import { CONTACT_SOURCE_LABELS, LEAD_STATUS_LABELS } from '@/components/contacts/contact-model';
import { formatCalendarDay } from '@/lib/format';

/** What rules can point at. */
export type Names = {
  tags: readonly { id: string; name: string }[];
  campaigns: readonly { id: string; name: string }[];
  fields: readonly CustomField[];
};
export type Match = SegmentRules['match'];
type Choice = { value: string; label: string };

export type DraftRule = {
  /** Only for the screen. */
  key: string;
  /** A field of the contract, or `custom:{fieldId}`; '' until chosen. */
  what: string;
  op: string;
  touch: 'first' | 'last';
  channel: 'whatsapp' | 'email';
  /** Tag, campaign or choice IDs, or values of a list. */
  values: string[];
  /** Cities with commas between them; the text or number of a custom field. */
  text: string;
  amount: string;
  unit: 'hours' | 'days';
  /** Days, or the numbers of "between". */
  from: string;
  to: string;
};
export type DraftGroup = { key: string; match: Match; rules: DraftRule[] };
export type DraftItem = DraftRule | DraftGroup;
export type Draft = { match: Match; items: DraftItem[] };
export const isGroup = (item: DraftItem): item is DraftGroup => 'rules' in item;

const newKey = () => crypto.randomUUID();
export const newRule = (): DraftRule => ({
  key: newKey(),
  what: '',
  op: '',
  touch: 'last',
  channel: 'whatsapp',
  values: [],
  text: '',
  amount: '30',
  unit: 'days',
  from: '',
  to: '',
});
export const newGroup = (): DraftGroup => ({ key: newKey(), match: 'any', rules: [newRule()] });
export const emptyDraft = (): Draft => ({ match: 'all', items: [newRule()] });

export const countRules = (draft: Draft) =>
  draft.items.reduce((n, item) => n + (isGroup(item) ? item.rules.length : 1), 0);

// ---- Fields, conditions, choices ---------------------------------------------------------------------------

export const FIELD_LABELS: Record<Exclude<SegmentRule['field'], 'custom_field'>, string> = {
  city: 'City',
  tag: 'Tag',
  source: 'How they were added',
  touch_source: 'Where they came from',
  touch_campaign: 'Ad campaign',
  touch_date: 'When they got in touch',
  lead_status: 'Lead status',
  last_activity: 'Last activity',
  created: 'Date added',
  customer_since: 'Became a customer',
  consent: 'Permission for messages',
};
type BuiltIn = keyof typeof FIELD_LABELS;
export const BUILT_IN = Object.keys(FIELD_LABELS) as BuiltIn[];

export const TOUCH_SOURCE_LABELS: Record<TouchSource, string> = {
  meta_lead_ad: 'Facebook and Instagram ads',
  website_form: 'Website form',
  import: 'Import',
  whatsapp: 'WhatsApp',
  email: 'Email',
  manual: 'Added by hand',
};
const CONSENT_LABELS = {
  granted: 'Gave permission',
  withdrawn: 'Took it back',
  none: 'Nothing recorded',
} as const;

/** What a rule asks for besides its condition. */
export type Shape = 'cities' | 'choices' | 'when' | 'ago' | 'text' | 'number' | 'days';

const customFieldOf = (what: string, names: Names) =>
  names.fields.find((field) => `custom:${field.id}` === what);
export const isCustom = (what: string) => what.startsWith('custom:');
export const hasTouch = (what: string) => what.startsWith('touch_');

/** Undefined: nothing chosen yet, or a custom field that is gone. */
export function shapeOf(what: string, names: Names): Shape | undefined {
  if (isCustom(what)) {
    const type = customFieldOf(what, names)?.type;
    if (type === undefined) return undefined;
    return ({ text: 'text', number: 'number', date: 'days', single_choice: 'choices' } as const)[
      type
    ];
  }
  switch (what) {
    case '':
      return undefined;
    case 'city':
      return 'cities';
    case 'touch_date':
    case 'created':
    case 'customer_since':
      return 'when';
    case 'last_activity':
      return 'ago';
    default:
      return 'choices';
  }
}

const IS: Choice[] = [
  { value: 'is', label: 'is any of' },
  { value: 'is_not', label: 'is none of' },
];
const SET: Choice[] = [
  { value: 'is_set', label: 'is filled in' },
  { value: 'is_not_set', label: 'is empty' },
];
const AGO: Choice[] = [
  { value: 'within', label: 'in the last' },
  { value: 'not_within', label: 'longer ago than' },
];
const BETWEEN: Choice = { value: 'between', label: 'between' };

export function opsOf(what: string, names: Names): Choice[] {
  if (what === 'tag') {
    return [
      { value: 'any', label: 'has any of' },
      { value: 'all', label: 'has all of' },
      { value: 'none', label: 'has none of' },
    ];
  }
  const exact = [
    { value: 'is', label: 'is' },
    { value: 'is_not', label: 'is not' },
  ];
  switch (shapeOf(what, names)) {
    case undefined:
      return [];
    case 'cities':
      return IS;
    case 'choices':
      return isCustom(what) ? [...IS, ...SET] : IS;
    case 'ago':
      return AGO;
    case 'when':
      return [...AGO, { value: 'this_month', label: 'this month' }, BETWEEN];
    case 'text':
      return [...exact, { value: 'contains', label: 'contains' }, ...SET];
    case 'number':
      return [...exact, BETWEEN, ...SET];
    case 'days':
      return [BETWEEN, ...SET];
  }
}

const labelled = <T extends string>(all: readonly T[], labels: Record<T, string>): Choice[] =>
  all.map((value) => ({ value, label: labels[value] }));

/** The values to choose from; `many`: a list of the business's own that can be long. */
export function choicesFor(what: string, names: Names): { many: boolean; choices: Choice[] } {
  const own = (list: readonly { id: string; name: string }[]) => ({
    many: true,
    choices: list.map(({ id, name }) => ({ value: id, label: name })),
  });
  switch (what) {
    case 'tag':
      return own(names.tags);
    case 'touch_campaign':
      return own(names.campaigns);
    case 'source':
      return {
        many: false,
        choices: labelled<ContactSource>(CONTACT_SOURCES, CONTACT_SOURCE_LABELS),
      };
    case 'lead_status':
      return { many: false, choices: labelled<LeadStatus>(LEAD_STATUSES, LEAD_STATUS_LABELS) };
    case 'touch_source':
      return { many: false, choices: labelled<TouchSource>(TOUCH_SOURCES, TOUCH_SOURCE_LABELS) };
    case 'consent':
      return {
        many: false,
        choices: labelled(['granted', 'withdrawn', 'none'] as const, CONSENT_LABELS),
      };
    default:
      return {
        many: false,
        choices: (customFieldOf(what, names)?.choices ?? []).map(({ id, label }) => ({
          value: id,
          label,
        })),
      };
  }
}

/** Another field: its first condition, and nothing left over from the field before. */
export function withField(rule: DraftRule, what: string, names: Names): DraftRule {
  return { ...newRule(), key: rule.key, what, op: opsOf(what, names)[0]?.value ?? '' };
}

// ---- From the contract ---------------------------------------------------------------------------------------

function whenPart(when: SegmentDateCondition): Partial<DraftRule> {
  switch (when.op) {
    case 'within':
    case 'not_within':
      return { op: when.op, amount: String(when.amount), unit: when.unit };
    case 'this_month':
      return { op: when.op };
    case 'between':
      return { op: when.op, from: when.from ?? '', to: when.to ?? '' };
  }
}

function fromRule(rule: SegmentRule): DraftRule {
  const base = { ...newRule(), what: rule.field as string };
  switch (rule.field) {
    case 'city':
      return { ...base, op: rule.op, text: rule.values.join(', ') };
    case 'tag':
      return { ...base, op: rule.op, values: rule.tagIds };
    case 'touch_campaign':
      return { ...base, op: rule.op, touch: rule.touch, values: rule.campaignIds };
    case 'source':
    case 'lead_status':
      return { ...base, op: rule.op, values: rule.values };
    case 'touch_source':
      return { ...base, op: rule.op, touch: rule.touch, values: rule.values };
    case 'consent':
      return { ...base, op: rule.op, channel: rule.channel, values: rule.values };
    case 'touch_date':
      return { ...base, touch: rule.touch, ...whenPart(rule.when) };
    case 'last_activity':
    case 'created':
    case 'customer_since':
      return { ...base, ...whenPart(rule.when) };
    case 'custom_field': {
      const { condition } = rule;
      const own = { ...base, what: `custom:${rule.fieldId}`, op: condition.op };
      if ('values' in condition) return { ...own, values: condition.values };
      if ('value' in condition) return { ...own, text: String(condition.value) };
      if (condition.op !== 'between') return own;
      const [from, to] =
        'min' in condition || 'max' in condition
          ? [condition.min, condition.max]
          : 'from' in condition || 'to' in condition
            ? [condition.from, condition.to]
            : [undefined, undefined];
      return { ...own, from: String(from ?? ''), to: String(to ?? '') };
    }
  }
}

export const toDraft = (rules: SegmentRules): Draft => ({
  match: rules.match,
  items: rules.items.map((item) =>
    'items' in item
      ? { key: newKey(), match: item.match, rules: item.items.map(fromRule) }
      : fromRule(item),
  ),
});

// ---- To the contract -----------------------------------------------------------------------------------------

const NUMBER = /^-?\d+(\.\d+)?$/;
export const citiesOf = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((city) => city.trim())
      .filter((city) => city !== ''),
  ),
];

/** The rule for the API, or what is still missing in words. */
export function toRule(draft: DraftRule, names: Names): { rule: SegmentRule } | { problem: string } {
  const { what, op, touch, values } = draft;
  const shape = shapeOf(what, names);
  if (shape === undefined) {
    return {
      problem: isCustom(what)
        ? 'This custom field no longer exists. Choose another one, or remove this rule.'
        : 'Choose what to look at.',
    };
  }
  const text = draft.text.trim();
  const from = draft.from.trim();
  const to = draft.to.trim();
  const between = (a: string, b: string, read: (value: string) => string | number) => ({
    op: 'between',
    ...(from === '' ? {} : { [a]: read(from) }),
    ...(to === '' ? {} : { [b]: read(to) }),
  });
  const noEnds = op === 'between' && from === '' && to === '';
  const same = (value: string) => value;

  let problem: string | null = null;
  let rule: object = {};
  if (op === 'is_set' || op === 'is_not_set') rule = { condition: { op } };
  else {
    switch (shape) {
      case 'cities':
        if (citiesOf(text).length === 0) problem = 'Type at least one city.';
        rule = { op, values: citiesOf(text) };
        break;
      case 'choices':
        if (values.length === 0) problem = 'Choose at least one.';
        if (isCustom(what)) rule = { condition: { op, values } };
        else if (what === 'tag') rule = { op, tagIds: values };
        else if (what === 'touch_campaign') rule = { op, campaignIds: values };
        else if (what === 'consent') rule = { op, channel: draft.channel, values };
        else rule = { op, values };
        break;
      case 'ago':
      case 'when':
        if (op === 'this_month') rule = { when: { op } };
        else if (op === 'between') {
          if (noEnds) problem = 'Choose at least one day.';
          else if (from !== '' && to !== '' && from > to) {
            problem = 'The first day must not be after the last.';
          }
          rule = { when: between('from', 'to', same) };
        } else {
          const amount = Number(draft.amount);
          if (!/^\d+$/.test(draft.amount.trim()) || amount < 1 || amount > 3650) {
            problem = 'Enter a whole number from 1 to 3650.';
          }
          rule = { when: { op, amount, unit: draft.unit } };
        }
        break;
      case 'text':
        if (text === '') problem = 'Type a text.';
        rule = { condition: { op, value: text } };
        break;
      case 'number':
        if (op === 'between') {
          if (noEnds) problem = 'Enter at least one number.';
          else if ([from, to].some((end) => end !== '' && !NUMBER.test(end))) {
            problem = 'Enter numbers only.';
          } else if (from !== '' && to !== '' && Number(from) > Number(to)) {
            problem = 'The first number must not be above the second.';
          }
          rule = { condition: between('min', 'max', Number) };
        } else {
          if (!NUMBER.test(text)) problem = 'Enter a number.';
          rule = { condition: { op, value: Number(text) } };
        }
        break;
      case 'days':
        if (noEnds) problem = 'Choose at least one day.';
        else if (from !== '' && to !== '' && from > to) {
          problem = 'The first day must not be after the last.';
        }
        rule = { condition: between('from', 'to', same) };
        break;
    }
  }
  if (problem !== null) return { problem };
  const field = customFieldOf(what, names);
  const parsed = segmentRuleSchema.safeParse({
    ...(field === undefined
      ? { field: what }
      : { field: 'custom_field', fieldId: field.id, type: field.type }),
    ...(hasTouch(what) ? { touch } : {}),
    ...rule,
  });
  return parsed.success
    ? { rule: parsed.data }
    : { problem: parsed.error.issues[0]?.message ?? 'Check this rule.' };
}

export type Built = {
  /** Null while something is missing. */
  rules: SegmentRules | null;
  /** By the key of the rule or group. */
  problems: ReadonlyMap<string, string>;
  /** From the path in an error of the API (`rules.items.0.items.1`) to the key. */
  keyAt: ReadonlyMap<string, string>;
};

export function toRules(draft: Draft, names: Names): Built {
  const problems = new Map<string, string>();
  const keyAt = new Map<string, string>();
  const read = (rule: DraftRule, path: string): SegmentRule[] => {
    keyAt.set(path, rule.key);
    const result = toRule(rule, names);
    if ('rule' in result) return [result.rule];
    problems.set(rule.key, result.problem);
    return [];
  };
  const items = draft.items.flatMap((item, i): SegmentRules['items'] => {
    const path = `rules.items.${String(i)}`;
    if (!isGroup(item)) return read(item, path);
    keyAt.set(path, item.key);
    if (item.rules.length === 0) problems.set(item.key, 'Add a rule, or remove this group.');
    return [
      {
        match: item.match,
        items: item.rules.flatMap((rule, j) => read(rule, `${path}.items.${String(j)}`)),
      },
    ];
  });
  const complete = problems.size === 0 && items.length > 0;
  return { rules: complete ? { match: draft.match, items } : null, problems, keyAt };
}

export const LIMITS = {
  /** In one group. */
  items: SEGMENT_LIMITS.itemsPerGroup,
  rules: SEGMENT_LIMITS.rules,
};

// ---- In words ------------------------------------------------------------------------------------------------

export const GONE = 'no longer there';

function describeRule(rule: SegmentRule, names: Names, locale: string): string {
  const draft = fromRule(rule);
  const { what, op } = draft;
  const field = customFieldOf(what, names);
  const base = isCustom(what)
    ? (field?.label ?? `A custom field that is ${GONE}`)
    : FIELD_LABELS[what as BuiltIn];
  const subject =
    base +
    (hasTouch(what) && draft.touch === 'first' ? ' (first time)' : '') +
    (what === 'consent' ? ` (${draft.channel === 'email' ? 'email' : 'WhatsApp'})` : '');
  const condition = opsOf(what, names).find((o) => o.value === op)?.label ?? op.replaceAll('_', ' ');
  const { choices } = choicesFor(what, names);
  const range = (show: (value: string) => string) =>
    draft.from === ''
      ? `up to ${show(draft.to)}`
      : draft.to === ''
        ? `from ${show(draft.from)}`
        : `between ${show(draft.from)} and ${show(draft.to)}`;
  if (op === 'between') {
    const day = (value: string) =>
      formatCalendarDay(value, locale, { day: 'numeric', month: 'short', year: 'numeric' }) ?? value;
    return `${subject}: ${range(day)}`;
  }
  if (op === 'this_month') return `${subject}: this month`;
  if (op === 'within' || op === 'not_within') {
    const unit = draft.amount === '1' ? draft.unit.slice(0, -1) : draft.unit;
    return `${subject}: ${condition} ${draft.amount} ${unit}`;
  }
  if (op === 'is_set' || op === 'is_not_set') return `${subject} ${condition}`;
  const chosen =
    draft.values.length === 0
      ? draft.text
      : draft.values
          .map((value) => choices.find((c) => c.value === value)?.label ?? GONE)
          .join(', ');
  const amount = draft.values.length > 0 ? draft.values.length : citiesOf(draft.text).length;
  return `${subject} ${(amount === 1 ? FOR_ONE[condition] : undefined) ?? condition} ${chosen}`;
}
/** "is any of Chennai" reads badly. */
const FOR_ONE: Readonly<Record<string, string>> = {
  'is any of': 'is',
  'is none of': 'is not',
  'has any of': 'is',
  'has all of': 'is',
  'has none of': 'is not',
};

/** The whole segment in one sentence, for the list. */
export function describeRules(rules: SegmentRules, names: Names, locale: string): string {
  const joined = (match: Match, parts: string[]) => parts.join(match === 'all' ? ' and ' : ' or ');
  return joined(
    rules.match,
    rules.items.map((item) => {
      if (!('items' in item)) return describeRule(item, names, locale);
      const inner = joined(
        item.match,
        item.items.map((rule) => describeRule(rule, names, locale)),
      );
      return rules.items.length === 1 || item.items.length === 1 ? inner : `(${inner})`;
    }),
  );
}
