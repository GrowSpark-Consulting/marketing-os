/**
 * What needs an approval, and how far the AI may go (Week 6; V1 plan 9.7; D39).
 *
 * GET   /api/v1/businesses/{businessId}/autonomy   → autonomySchema                       (any member)
 * PATCH /api/v1/businesses/{businessId}/autonomy   updateAutonomyRequestSchema → autonomySchema (Owner, Admin)
 *
 * - `autonomyLevel`: `manual`: the AI only drafts, everything else it wants waits in the Approvals inbox. `assist`
 *   (default): it asks for whatever is on the approval list. `autopilot`: it does those within `limits` by itself; never
 *   above a money limit, never a website, never a connected account.
 * - `limits`: this business's own thresholds. Every change is in the activity log.
 * - `policy`: the rules themselves, one row per kind of action, for a "what needs approval" screen. The same for every
 *   business; read only.
 *
 * Send only what changes; `null` turns a limit off. Errors: 400, 401, 403 `role_not_allowed` (Editor, Viewer), 404.
 */
import { z } from 'zod';
import { moneySchema } from './money.js';

export const AUTONOMY_LEVELS = ['manual', 'assist', 'autopilot'] as const;
export const autonomyLevelSchema = z.enum(AUTONOMY_LEVELS);
export type AutonomyLevelName = z.infer<typeof autonomyLevelSchema>;

/** Who asks. A Viewer asks for nothing. `system`: our own jobs, with nobody behind them. */
export const POLICY_ACTORS = ['owner', 'admin', 'editor', 'ai', 'system'] as const;
export type PolicyActor = (typeof POLICY_ACTORS)[number];

export const POLICY_OUTCOMES = [
  /** Done at once and logged. */
  'runs',
  /** Done at once after the person has confirmed a summary of what happens (409 `confirmation_required`, D33, D40). */
  'confirm',
  /** Done at once within the business's limits, else it waits for approval. */
  'within_limits',
  /** Waits in the Approvals inbox. */
  'approval',
  /** Refused (403). */
  'never',
] as const;
export const policyOutcomeSchema = z.enum(POLICY_OUTCOMES);
export type PolicyOutcome = z.infer<typeof policyOutcomeSchema>;

const actorRulesSchema = z.strictObject({
  owner: policyOutcomeSchema,
  admin: policyOutcomeSchema,
  editor: policyOutcomeSchema,
  ai: policyOutcomeSchema,
  system: policyOutcomeSchema,
});
export const policyRulesSchema = z.strictObject({
  manual: actorRulesSchema,
  assist: actorRulesSchema,
  autopilot: actorRulesSchema,
});
export type PolicyRules = z.infer<typeof policyRulesSchema>;

export const POLICY_GROUPS = [
  'ads',
  'broadcasts',
  'website',
  'content',
  'automations',
  'accounts',
  'data',
  'everyday',
] as const;

export const actionPolicySchema = z.strictObject({
  /** `meta.campaign.publish`, … Show `label`. */
  actionType: z.string(),
  label: z.string(),
  group: z.enum(POLICY_GROUPS),
  /** The person must have signed in recently (403 `reauth_required`). */
  recentLogin: z.boolean(),
  rules: policyRulesSchema,
});
export type ActionPolicy = z.infer<typeof actionPolicySchema>;

/** What can happen to a post or blog after its plan was approved. Which ones need a new approval is a setting. */
export const PLAN_ITEM_CHANGES = [
  'typo_fixed',
  'text_rewritten',
  'ai_regenerated',
  'media_replaced',
  'link_changed',
  'offer_changed',
  'channel_changed',
  'time_moved',
] as const;
export const planItemChangeSchema = z.enum(PLAN_ITEM_CHANGES);
export type PlanItemChange = z.infer<typeof planItemChangeSchema>;

const limitMoney = moneySchema.extend({ amountMinor: moneySchema.shape.amountMinor.positive() });
const people = z.int().min(1).max(1_000_000);

export const autonomyLimitsSchema = z.strictObject({
  /**
   * How much a live budget may be raised in one day without approval, by an Editor and by the AI on Autopilot: within this
   * amount AND within `budgetChangePercentPerDay`. A person's cut never needs approval; the AI's must stay within both too.
   * Default ₹2,000. Null, or an ad account in another currency: only the percentage counts.
   */
  budgetChangePerDay: limitMoney.nullable(),
  /** The same as a percentage of the budget at the start of the day. Default 20. */
  budgetChangePercentPerDay: z.number().min(0).max(100),
  /** Autopilot: the most one action of the AI may spend in a month. Default null: nothing. */
  autopilotSpend: limitMoney.nullable(),
  /** Autopilot: the most people one action of the AI may reach. Default null: nobody. */
  autopilotPeople: people.nullable(),
  /** Autopilot: the AI may change what is already live (ads, automations, posts). Default false. */
  autopilotLiveChanges: z.boolean(),
});
export type AutonomyLimits = z.infer<typeof autonomyLimitsSchema>;

export const autonomySchema = z.strictObject({
  autonomyLevel: autonomyLevelSchema,
  limits: autonomyLimitsSchema,
  /** How long a request waits before it expires; null: each action's own time, normally 72 hours. */
  approvalExpiryHours: z.int().min(1).max(720).nullable(),
  /** After one of these, an item of an approved plan needs an approval of its own. */
  materialChanges: z.array(planItemChangeSchema),
  policy: z.array(actionPolicySchema),
});
export type Autonomy = z.infer<typeof autonomySchema>;

export const updateAutonomyRequestSchema = z
  .strictObject({
    autonomyLevel: autonomyLevelSchema.optional(),
    limits: autonomyLimitsSchema.partial().optional(),
    approvalExpiryHours: autonomySchema.shape.approvalExpiryHours.optional(),
    materialChanges: z
      .array(planItemChangeSchema)
      .max(PLAN_ITEM_CHANGES.length)
      .refine((list) => new Set(list).size === list.length, { error: 'Name each change once' })
      .optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    error: 'Send at least one field to change',
  });
export type UpdateAutonomyRequest = z.infer<typeof updateAutonomyRequestSchema>;
