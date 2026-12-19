/**
 * Actions through the action gateway (Week 1 plan day 6; CLAUDE.md rule 21; V1 plan 9.7).
 *
 * POST /api/v1/businesses/{businessId}/actions  executeActionRequestSchema → 202 actionResultSchema
 *      (Owner, Admin, Editor; each action type also names its own permission)
 *
 * Every important action takes one path: permission → autonomy level → limits → consent → either a
 * pending approval (Owners and Admins are notified) or a queued job → the activity log. This route
 * exists for the test actions that prove the path this week; from week 2 each module's own routes
 * call the same gateway.
 *
 * Action types callable here: ACTION_TYPES. `test.broadcast` is a fake send: an Editor's request
 * becomes a pending approval; an Owner's or Admin's runs directly (logged as self-approved).
 *
 * Errors: 400 VALIDATION_ERROR (unknown type, bad input), 401, 403 FORBIDDEN
 * (`details.reason: role_not_allowed`), 404 NOT_FOUND (another business), 402 AI_ALLOWANCE_REACHED
 * and 428 AI_CONFIRM_REQUIRED (test.ai_generation), 409 CONFLICT (Idempotency-Key), 429, 503.
 */
import { z } from 'zod';
import { approvalSchema } from './approvals.js';

export const ACTION_TYPES = ['test.ai_generation', 'test.broadcast'] as const;
export const actionTypeSchema = z.enum(ACTION_TYPES);
export type ActionType = z.infer<typeof actionTypeSchema>;

/** Input per action type. */
export const testAiGenerationInputSchema = z.strictObject({
  /** The test is light, so it never needs confirming; kept for symmetry with POST …/ai/test. */
  confirmed: z.boolean().optional(),
});
export const testBroadcastInputSchema = z.strictObject({
  /** How many (fake) people it would reach: compared with the business's limits. */
  recipients: z.int().min(1).max(100_000),
});

export const executeActionRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('test.ai_generation'),
    input: testAiGenerationInputSchema.default({}),
    reason: z.string().trim().min(1).max(1000).optional(),
  }),
  z.strictObject({
    type: z.literal('test.broadcast'),
    input: testBroadcastInputSchema,
    reason: z.string().trim().min(1).max(1000).optional(),
  }),
]);
export type ExecuteActionRequest = z.input<typeof executeActionRequestSchema>;

/**
 * Actions that message contacts (day 11): how many contacts the action goes on with and how many
 * were left out (no consent, withdrawn, no address, not found). Absent for other actions.
 */
export const actionRecipientsSchema = z.strictObject({
  allowed: z.int().nonnegative(),
  excluded: z.int().nonnegative(),
});

export const actionResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    /** Queued now: follow it with GET …/jobs/{jobId}. */
    outcome: z.literal('queued'),
    jobId: z.string(),
    /** An Owner or Admin ran an approval-class action of their own without the inbox. */
    selfApproved: z.boolean(),
    recipients: actionRecipientsSchema.optional(),
  }),
  z.strictObject({
    /** Waiting in the Approvals inbox. */
    outcome: z.literal('pending_approval'),
    approval: approvalSchema,
    recipients: actionRecipientsSchema.optional(),
  }),
]);
export type ActionResult = z.infer<typeof actionResultSchema>;
