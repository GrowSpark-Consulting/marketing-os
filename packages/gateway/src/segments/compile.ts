/**
 * Segment rules → a Prisma filter on contacts (D35; contracts shared/segments.ts).
 *
 * - The rules were parsed by `segmentRulesSchema`: a fixed list of fields and operators, two levels. Values only ever
 *   become values of a filter written here, never a field name, an operator or SQL. A custom field's ID is a UUID and
 *   goes in as a JSON path parameter.
 * - The business is not in here: the tenant client adds it to every query. IDs of another business (a tag, a
 *   campaign) match nothing; saving them is refused (references.ts).
 * - `is_not` and `none` include contacts without a value. SQL would leave them out (NOT NULL is NULL), so every one
 *   of them says so.
 */
import type {
  ConsentChannel,
  SegmentCustomFieldRule,
  SegmentDateCondition,
  SegmentGroup,
  SegmentRule,
  SegmentRules,
} from '@marketing-os/contracts';
import { cleanContactText, likeLiteral, localDay, zonedDayStart } from '@marketing-os/core';
import { JSON_VALUE_MISSING } from '@marketing-os/db';

export interface SegmentClock {
  now: Date;
  /** The business's timezone: calendar days and months. */
  timezone: string;
}

type Filter = Record<string, unknown>;

const HOUR_MS = 60 * 60 * 1000;
const NOTHING: Filter = { id: { in: [] } };

function range(when: SegmentDateCondition, { now, timezone }: SegmentClock): Filter {
  switch (when.op) {
    case 'within':
    case 'not_within': {
      const hours = when.unit === 'days' ? when.amount * 24 : when.amount;
      const since = new Date(now.getTime() - hours * HOUR_MS);
      return when.op === 'within' ? { gte: since } : { lt: since };
    }
    case 'this_month': {
      const month = localDay(now, timezone).slice(0, 7);
      const [year = 0, number = 1] = month.split('-').map(Number);
      const next = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
      return { gte: zonedDayStart(`${month}-01`, timezone), lt: zonedDayStart(next, timezone) };
    }
    case 'between':
      return {
        ...(when.from === undefined ? {} : { gte: zonedDayStart(when.from, timezone) }),
        ...(when.to === undefined ? {} : { lt: zonedDayStart(when.to, timezone, 1) }),
      };
  }
}

function customField(rule: SegmentCustomFieldRule): Filter {
  const where = (filter: Filter): Filter => ({
    customFields: { path: [rule.fieldId], ...filter },
  });
  const missing = where({ equals: JSON_VALUE_MISSING });
  const oneOf = (values: readonly (string | number)[]): Filter => ({
    OR: values.map((value) => where({ equals: value })),
  });
  const isOrNot = (op: 'is' | 'is_not', values: readonly (string | number)[]): Filter =>
    op === 'is' ? oneOf(values) : { OR: [missing, { NOT: oneOf(values) }] };
  const { condition } = rule;
  switch (condition.op) {
    case 'is_set':
      return { NOT: missing };
    case 'is_not_set':
      return missing;
    case 'is':
    case 'is_not':
      return isOrNot(condition.op, 'values' in condition ? condition.values : [condition.value]);
    case 'contains':
      return where({ string_contains: likeLiteral(condition.value), mode: 'insensitive' });
    case 'between': {
      const from =
        'from' in condition ? condition.from : 'min' in condition ? condition.min : undefined;
      const to = 'to' in condition ? condition.to : 'max' in condition ? condition.max : undefined;
      return {
        AND: [
          ...(from === undefined ? [] : [where({ gte: from })]),
          ...(to === undefined ? [] : [where({ lte: to })]),
        ],
      };
    }
  }
}

const CONSENT_COLUMN = {
  whatsapp: 'whatsappConsent',
  email: 'emailConsent',
} as const satisfies Record<ConsentChannel, string>;
const CONSENT_STATES = ['granted', 'withdrawn', 'none'] as const;

function compileRule(rule: SegmentRule, clock: SegmentClock): Filter {
  switch (rule.field) {
    case 'city': {
      const is = {
        OR: rule.values.map((city) => ({
          city: { equals: likeLiteral(cleanContactText(city)), mode: 'insensitive' },
        })),
      };
      return rule.op === 'is' ? is : { OR: [{ city: null }, { NOT: is }] };
    }
    case 'tag': {
      const tagged = (tagIds: readonly string[]) => ({ tagId: { in: [...tagIds] } });
      if (rule.op === 'none') return { tagLinks: { none: tagged(rule.tagIds) } };
      if (rule.op === 'any') return { tagLinks: { some: tagged(rule.tagIds) } };
      return { AND: rule.tagIds.map((tagId) => ({ tagLinks: { some: tagged([tagId]) } })) };
    }
    case 'source':
    case 'lead_status': {
      const column = rule.field === 'source' ? 'source' : 'leadStatus';
      return { [column]: rule.op === 'is' ? { in: rule.values } : { notIn: rule.values } };
    }
    case 'touch_source':
    case 'touch_campaign':
    case 'touch_date': {
      const relation = `${rule.touch}Touch`;
      const touch = (is: Filter): Filter => ({ [relation]: { is } });
      if (rule.field === 'touch_date') return touch({ occurredAt: range(rule.when, clock) });
      const [column, wanted] =
        rule.field === 'touch_source'
          ? (['source', rule.values] as const)
          : (['campaignId', rule.campaignIds] as const);
      if (rule.op === 'is') return touch({ [column]: { in: wanted } });
      const other = { [column]: { notIn: wanted } };
      return {
        OR: [
          { [`${relation}Id`]: null },
          touch(column === 'campaignId' ? { OR: [{ campaignId: null }, other] } : other),
        ],
      };
    }
    case 'last_activity':
      return { lastActivityAt: range(rule.when, clock) };
    case 'created':
      return { createdAt: range(rule.when, clock) };
    case 'customer_since':
      return { leadStatus: 'customer', customerSince: range(rule.when, clock) };
    case 'consent': {
      const states = CONSENT_STATES.filter(
        (state) => rule.values.includes(state) === (rule.op === 'is'),
      );
      const column = CONSENT_COLUMN[rule.channel];
      if (states.length === 0) return NOTHING;
      return {
        OR: states.map((state) => ({ [column]: state === 'none' ? null : state })),
      };
    }
    case 'custom_field':
      return customField(rule);
  }
}

/**
 * Rules of one group about the same touch become one condition on it. Prisma joins the touches once per relation
 * filter, and each join reads all touches of the business again.
 */
function mergeTouches(items: readonly Filter[], match: 'AND' | 'OR'): Filter[] {
  const rest: Filter[] = [];
  const touches = new Map<string, unknown[]>();
  for (const item of items) {
    const relation = ['firstTouch', 'lastTouch'].find((name) => name in item);
    if (relation === undefined) rest.push(item);
    else {
      const { is } = item[relation] as { is: unknown };
      touches.set(relation, [...(touches.get(relation) ?? []), is]);
    }
  }
  return [
    ...rest,
    ...[...touches].map(([relation, all]) => ({ [relation]: { is: { [match]: all } } })),
  ];
}

function compileGroup(group: SegmentGroup | SegmentRules, clock: SegmentClock): Filter {
  const items = group.items.map((item) =>
    'items' in item ? compileGroup(item, clock) : compileRule(item, clock),
  );
  const match = group.match === 'all' ? 'AND' : 'OR';
  return { [match]: mergeTouches(items, match) };
}

/** The filter of these rules. Use it as one item of `AND`, beside `ACTIVE`, on `ctx.db.contact`. */
export function compileSegmentRules(rules: SegmentRules, clock: SegmentClock): object {
  return compileGroup(rules, clock);
}
