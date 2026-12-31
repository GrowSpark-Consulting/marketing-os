/**
 * Segments: saved filters on contacts, for broadcasts and email campaigns (V1 plan 3.3; Week 5; D35).
 *
 * Base: /api/v1/businesses/{businessId}/contacts/segments
 * GET    …/segments                         ?cursor&limit → segmentListSchema            (any member)
 * POST   …/segments                         createSegmentRequestSchema → 201 segmentSchema (Owner, Admin, Editor)
 * POST   …/segments/preview                 previewSegmentRequestSchema → segmentPreviewSchema (any member)
 * POST   …/segments/suggest                 suggestSegmentRequestSchema → segmentSuggestionSchema (Owner, Admin, Editor)
 * GET    …/segments/{segmentId}             → segmentSchema                              (any member)
 * PATCH  …/segments/{segmentId}             updateSegmentRequestSchema → segmentSchema   (Owner, Admin, Editor)
 * DELETE …/segments/{segmentId}             → 204                                        (Owner, Admin, Editor)
 * GET    …/segments/{segmentId}/count       ?channel → segmentCountSchema                (any member)
 * GET    …/segments/{segmentId}/contacts    ?cursor&limit → contactListSchema            (any member)
 *
 * - The rules are data: a group of rules (`all` = AND, `any` = OR); an item of the outer group may be one more group.
 *   No deeper.
 * - `is_not` and `none` are the exact opposite of `is` and `any`: contacts without a value are included.
 * - Counts are kept for 30 seconds (`countedAt` says from when).
 * - Every business starts with four ready segments (`presetKey` is set). They are ordinary segments: rename, change
 *   or delete them.
 * - A tag, custom field, choice or campaign that is gone makes a segment unusable until it is changed (`issues` is not
 *   empty): its count and contacts, and every broadcast to it, answer 409 `segment_needs_attention`. It would
 *   otherwise quietly reach other people, e.g. when an excluded tag is deleted.
 *
 * - `suggest`: AI turns a plain sentence into rules, to fill the builder with. Nothing is saved: the person checks the rules
 *   and saves them with POST …/segments. A light AI task. When AI cannot help: 503 with `details.reason` `ai_paused`,
 *   `ai_unavailable` or `ai_answer_unusable`, 409 `ai_paused_by_owner`, 429; the builder keeps working by hand.
 *
 * Sending to a segment is server code, not an endpoint: docs/api/week-5-contract-answers.md.
 *
 * Errors: 400 (also `unknown_tag`, `unknown_field`, `unknown_choice`, `field_type_mismatch`, `unknown_campaign` in
 * `details.issues[].code`), 401, 403, 404, 409 (SEGMENT_CONFLICT_REASONS). Idempotency-Key on create.
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { touchSourceSchema } from './contact-touches.js';
import {
  CONTACT_LIMITS,
  consentChannelSchema,
  contactListItemSchema,
  contactSourceSchema,
  leadStatusSchema,
} from './contacts.js';
import { calendarDateSchema } from './money.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

export const SEGMENT_LIMITS = Object.freeze({
  perBusiness: 100,
  nameMax: 100,
  /** Items in one group (a rule or, in the outer group, another group). */
  itemsPerGroup: 20,
  /** Rules in all. */
  rules: 50,
  valuesPerRule: 50,
  tagsPerRule: 20,
  /** Contacts in a preview. */
  previewContacts: 20,
  /** The sentence AI makes rules from. */
  sentenceMax: 300,
});

export const SEGMENT_CONFLICT_REASONS = [
  'segment_name_taken',
  'segment_limit_reached',
  /** It names a tag, field, choice or campaign that is gone (`details.issues`). */
  'segment_needs_attention',
] as const;
export type SegmentConflictReason = (typeof SEGMENT_CONFLICT_REASONS)[number];

// ---- Rules ---------------------------------------------------------------------------------------------------

const values = <T extends z.ZodType>(item: T) =>
  z.array(item).min(1).max(SEGMENT_LIMITS.valuesPerRule);
const isOrNot = z.enum(['is', 'is_not']);

/** Conditions on a moment. Calendar days and months are the business's timezone's. */
const amount = { amount: z.int().min(1).max(3650), unit: z.enum(['hours', 'days']) };
const dateConditions = {
  /** At most this long ago. */
  within: z.strictObject({ op: z.literal('within'), ...amount }),
  /** Longer ago than this. A moment that never was (no touch, not a customer) does not match. */
  notWithin: z.strictObject({ op: z.literal('not_within'), ...amount }),
  thisMonth: z.strictObject({ op: z.literal('this_month') }),
  /** Both days included; at least one of them. */
  between: z
    .strictObject({
      op: z.literal('between'),
      from: calendarDateSchema.optional(),
      to: calendarDateSchema.optional(),
    })
    .refine((d) => d.from !== undefined || d.to !== undefined, { error: 'Add a day.' })
    .refine((d) => d.from === undefined || d.to === undefined || d.from <= d.to, {
      error: '`from` must not be after `to`',
      path: ['from'],
    }),
};
export const segmentDateConditionSchema = z.discriminatedUnion('op', [
  dateConditions.within,
  dateConditions.notWithin,
  dateConditions.thisMonth,
  dateConditions.between,
]);
export type SegmentDateCondition = z.infer<typeof segmentDateConditionSchema>;

const customField = { field: z.literal('custom_field'), fieldId: uuid };
const text = z.string().trim().min(1).max(CONTACT_LIMITS.customTextMax);
/** `is_set`, `is_not_set`: for every type. */
const setOp = z.enum(['is_set', 'is_not_set']);
/** By the field's type, which must be the field's own (400 `field_type_mismatch`). */
export const segmentCustomFieldRuleSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...customField,
    type: z.literal('text'),
    condition: z.discriminatedUnion('op', [
      /** The whole text, as typed (capitals count). `contains` ignores capitals. */
      z.strictObject({ op: isOrNot, value: text }),
      z.strictObject({ op: z.literal('contains'), value: text }),
      z.strictObject({ op: setOp }),
    ]),
  }),
  z.strictObject({
    ...customField,
    type: z.literal('number'),
    condition: z.discriminatedUnion('op', [
      z.strictObject({ op: isOrNot, value: z.number() }),
      /** Both included; at least one of them. */
      z
        .strictObject({
          op: z.literal('between'),
          min: z.number().optional(),
          max: z.number().optional(),
        })
        .refine((n) => n.min !== undefined || n.max !== undefined, { error: 'Add a number.' })
        .refine((n) => n.min === undefined || n.max === undefined || n.min <= n.max, {
          error: '`min` must not be above `max`',
          path: ['min'],
        }),
      z.strictObject({ op: setOp }),
    ]),
  }),
  z.strictObject({
    ...customField,
    type: z.literal('date'),
    condition: z.discriminatedUnion('op', [dateConditions.between, z.strictObject({ op: setOp })]),
  }),
  z.strictObject({
    ...customField,
    type: z.literal('single_choice'),
    condition: z.discriminatedUnion('op', [
      /** Choice IDs. */
      z.strictObject({ op: isOrNot, values: values(uuid) }),
      z.strictObject({ op: setOp }),
    ]),
  }),
]);
export type SegmentCustomFieldRule = z.infer<typeof segmentCustomFieldRuleSchema>;

const whichTouch = z.enum(['first', 'last']);

export const segmentRuleSchema = z.discriminatedUnion('field', [
  /** Capitals do not count. */
  z.strictObject({
    field: z.literal('city'),
    op: isOrNot,
    values: values(z.string().trim().min(1).max(CONTACT_LIMITS.cityMax)),
  }),
  z.strictObject({
    field: z.literal('tag'),
    /** Any of them, all of them, or none of them. */
    op: z.enum(['any', 'all', 'none']),
    tagIds: z.array(uuid).min(1).max(SEGMENT_LIMITS.tagsPerRule),
  }),
  /** How the contact was first added (`source` of the contact list). */
  z.strictObject({ field: z.literal('source'), op: isOrNot, values: values(contactSourceSchema) }),
  z.strictObject({
    field: z.literal('lead_status'),
    op: isOrNot,
    values: values(leadStatusSchema),
  }),
  /** The first or last touch (contact-touches.ts): its source, its campaign (ours), its time. */
  z.strictObject({
    field: z.literal('touch_source'),
    touch: whichTouch,
    op: isOrNot,
    values: values(touchSourceSchema),
  }),
  z.strictObject({
    field: z.literal('touch_campaign'),
    touch: whichTouch,
    op: isOrNot,
    campaignIds: values(uuid),
  }),
  z.strictObject({
    field: z.literal('touch_date'),
    touch: whichTouch,
    when: segmentDateConditionSchema,
  }),
  /**
   * The person's last activity: added, a new touch (not an import), a message from them, a note or a lead status
   * change. Not: edits, tags, imports, or messages we send.
   */
  z.strictObject({
    field: z.literal('last_activity'),
    when: z.discriminatedUnion('op', [dateConditions.within, dateConditions.notWithin]),
  }),
  z.strictObject({ field: z.literal('created'), when: segmentDateConditionSchema }),
  /** When a customer became one. Never matches someone who is not a customer now. */
  z.strictObject({ field: z.literal('customer_since'), when: segmentDateConditionSchema }),
  /** `none`: nothing recorded, so no messages. */
  z.strictObject({
    field: z.literal('consent'),
    channel: consentChannelSchema,
    op: isOrNot,
    values: values(z.enum(['granted', 'withdrawn', 'none'])),
  }),
  segmentCustomFieldRuleSchema,
]);
export type SegmentRule = z.infer<typeof segmentRuleSchema>;

const match = z.enum(['all', 'any']);
const items = <T extends z.ZodType>(item: T) =>
  z.array(item).min(1).max(SEGMENT_LIMITS.itemsPerGroup);
export const segmentGroupSchema = z.strictObject({ match, items: items(segmentRuleSchema) });
export type SegmentGroup = z.infer<typeof segmentGroupSchema>;

/** `{ match: 'all', items: [rule, { match: 'any', items: [rule, rule] }] }` */
export const segmentRulesSchema = z
  .strictObject({ match, items: items(z.union([segmentRuleSchema, segmentGroupSchema])) })
  .refine(
    (rules) =>
      rules.items.reduce((n, item) => n + ('items' in item ? item.items.length : 1), 0) <=
      SEGMENT_LIMITS.rules,
    { error: `At most ${String(SEGMENT_LIMITS.rules)} rules`, path: ['items'] },
  );
export type SegmentRules = z.infer<typeof segmentRulesSchema>;

// ---- Segments ------------------------------------------------------------------------------------------------

export const SEGMENT_PRESET_KEYS = [
  'new_leads_waiting',
  'recent_customers',
  'meta_leads_this_month',
  'inactive_60_days',
] as const;
export const segmentPresetKeySchema = z.enum(SEGMENT_PRESET_KEYS);
export type SegmentPresetKey = z.infer<typeof segmentPresetKeySchema>;

export const SEGMENT_ISSUE_CODES = [
  'unknown_tag',
  'unknown_field',
  'field_type_mismatch',
  'unknown_choice',
  'unknown_campaign',
] as const;
/** The same shape as `details.issues` of a 400: `path` leads to the rule, e.g. `rules.items.0`. */
export const segmentIssueSchema = z.strictObject({
  path: z.string(),
  code: z.enum(SEGMENT_ISSUE_CODES),
  message: z.string(),
});
export type SegmentIssue = z.infer<typeof segmentIssueSchema>;

export const segmentSchema = z.strictObject({
  id: uuid,
  name: z.string(),
  rules: segmentRulesSchema,
  /** One of the four ready segments every business starts with; stays when it is changed. */
  presetKey: segmentPresetKeySchema.nullable(),
  /** Not empty: it names something that is gone and cannot be used until it is changed. */
  issues: z.array(segmentIssueSchema),
  createdBy: activityActorSchema,
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type Segment = z.infer<typeof segmentSchema>;
/** By name. */
export const segmentListSchema = apiListSchema(segmentSchema);
export const listSegmentsQuerySchema = paginationQuerySchema;

const name = z.string().trim().min(1).max(SEGMENT_LIMITS.nameMax);
export const createSegmentRequestSchema = z.strictObject({ name, rules: segmentRulesSchema });
export type CreateSegmentRequest = z.infer<typeof createSegmentRequestSchema>;
/** `rules` replaces all rules. */
export const updateSegmentRequestSchema = z
  .strictObject({ name: name.optional(), rules: segmentRulesSchema.optional() })
  .refine((body) => Object.keys(body).length > 0, { error: 'Send at least one field to change' });
export type UpdateSegmentRequest = z.infer<typeof updateSegmentRequestSchema>;

/** Why someone in the segment cannot be messaged on a channel. */
export const SEGMENT_EXCLUSION_REASONS = [
  'not_found',
  'no_phone',
  'no_email',
  'no_consent',
  'withdrawn',
] as const;
/** Counts per reason; a reason that did not occur is left out. */
export const segmentExclusionsSchema = z.strictObject({
  not_found: z.int().positive().optional(),
  no_phone: z.int().positive().optional(),
  no_email: z.int().positive().optional(),
  no_consent: z.int().positive().optional(),
  withdrawn: z.int().positive().optional(),
});
export type SegmentExclusions = z.infer<typeof segmentExclusionsSchema>;

const counted = {
  /** Contacts in the segment. */
  count: z.int().nonnegative(),
  /** With `channel`: how many of them may be messaged on it now; null without. For the cost preview. */
  reachable: z
    .strictObject({
      channel: consentChannelSchema,
      allowed: z.int().nonnegative(),
      excluded: segmentExclusionsSchema,
    })
    .nullable(),
  countedAt: isoDate,
};
export const segmentCountSchema = z.strictObject(counted);
export type SegmentCount = z.infer<typeof segmentCountSchema>;
export const segmentCountQuerySchema = z.object({ channel: consentChannelSchema.optional() });

/** Rules that are not saved yet: the count and the first contacts, newest first. */
export const previewSegmentRequestSchema = z.strictObject({
  rules: segmentRulesSchema,
  channel: consentChannelSchema.optional(),
});
export type PreviewSegmentRequest = z.infer<typeof previewSegmentRequestSchema>;
export const segmentPreviewSchema = z.strictObject({
  ...counted,
  contacts: z.array(contactListItemSchema),
});
export type SegmentPreview = z.infer<typeof segmentPreviewSchema>;

/** One sentence: "leads from Meta this month who haven't been contacted". */
export const suggestSegmentRequestSchema = z.strictObject({
  sentence: z.string().trim().min(3).max(SEGMENT_LIMITS.sentenceMax),
});
export type SuggestSegmentRequest = z.infer<typeof suggestSegmentRequestSchema>;
export const segmentSuggestionSchema = z.strictObject({
  /** Null: nothing in the sentence can be said with these rules. */
  suggestion: z
    .strictObject({
      name: z.string(),
      rules: segmentRulesSchema,
      /** One or two sentences: how the sentence was read. */
      why: z.string(),
    })
    .nullable(),
  /** Parts of the sentence no rule covers. Show them: the segment is wider than what was asked for. */
  leftOut: z.array(z.string()),
  /** AI credits this used. */
  credits: z.int().nonnegative(),
});
export type SegmentSuggestion = z.infer<typeof segmentSuggestionSchema>;

export const listSegmentContactsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
});
