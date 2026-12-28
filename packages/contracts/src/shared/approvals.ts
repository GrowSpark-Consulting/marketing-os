/**
 * The Approvals inbox (Week 1 plan day 6; V1 plan 9.7). Requested by Developer B
 * (apps/web/docs/contract-requests/approvals-notifications-activity.md, §1).
 *
 * GET  /api/v1/businesses/{businessId}/approvals                ?cursor&limit&status → approvalListSchema (any member)
 * GET  /api/v1/businesses/{businessId}/approvals/{approvalId}   → approvalSchema                     (any member)
 * POST /api/v1/businesses/{businessId}/approvals/{approvalId}/approve  approveRequestSchema → approvalSchema (Owner, Admin)
 * POST /api/v1/businesses/{businessId}/approvals/{approvalId}/reject   rejectRequestSchema  → approvalSchema (Owner, Admin)
 * POST /api/v1/businesses/{businessId}/approvals/{approvalId}/cancel   → approvalSchema (the requester, or Owner/Admin)
 *
 * - Approvals happen only here (V1 plan 9.7): never by email, never in a notification.
 * - Without `status`, the list shows pending items first, then the rest; each group newest first.
 *   With `status`, only that status, newest first. Pass `nextCursor` back as `cursor` (same filter).
 * - Approve re-checks that the action is still allowed and not expired, then queues the exact
 *   stored action. Only a pending approval can change, so a double click runs the action once: the
 *   second click gets 409 `approval_not_pending`. Approve, reject and cancel accept `Idempotency-Key`
 *   (shared/idempotency.ts): a network retry with the same key gets the first answer again.
 * - A campaign that changed since it was sent for approval cannot be approved (day 21): 409 with
 *   `details.reason` `draft_changed` (campaigns.ts). The approval is then `cancelled` with `stale: true`,
 *   the draft is open again, and the person who asked reviews it and submits it again.
 * - Pending approvals expire after 72 hours by default (per action type; business setting
 *   `approvals.expiry_hours`); a job marks them `expired`.
 *
 * Errors:
 * - 400 VALIDATION_ERROR: bad input (a rejection needs a note).
 * - 401, 403 FORBIDDEN (`details.reason: role_not_allowed`: Editor or Viewer approving or
 *   rejecting; cancelling someone else's request without Owner or Admin), 404 NOT_FOUND (no such
 *   approval in this business, or a business the caller does not belong to: never 403).
 * - 409 CONFLICT with `details.reason` from APPROVAL_CONFLICT_REASONS and `details.status`, the
 *   approval's current status: show it and refresh the item.
 * - 429 RATE_LIMITED, 503 SERVICE_UNAVAILABLE (retry later).
 */
import { z } from 'zod';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { actorTypeSchema } from './context.js';

const isoDate = z.iso.datetime({ offset: false });

export const APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
] as const;
export const approvalStatusSchema = z.enum(APPROVAL_STATUSES);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

/** `details.reason` of a 409 CONFLICT from the approve, reject and cancel routes. */
export const APPROVAL_CONFLICT_REASONS = [
  /** Already approved, rejected, cancelled or expired (e.g. the second of two clicks). */
  'approval_not_pending',
  /** Past its expiry: it is now `expired`. */
  'approval_expired',
  /**
   * On approve: the action is no longer allowed (the requester left or lost the role, the action
   * type was withdrawn, or a check such as the AI allowance now refuses it). It stays pending:
   * reject it with a note.
   */
  'action_no_longer_allowed',
] as const;
export const approvalConflictReasonSchema = z.enum(APPROVAL_CONFLICT_REASONS);
export type ApprovalConflictReason = z.infer<typeof approvalConflictReasonSchema>;

export const approvalConflictDetailsSchema = z.strictObject({
  reason: approvalConflictReasonSchema,
  status: approvalStatusSchema,
});

/** Who asked: a member, or the AI acting for a member (then `reason` is always present). */
export const approvalRequesterSchema = z.strictObject({
  type: actorTypeSchema,
  userId: z.uuid().nullable(),
  /** Name, else email; null when unknown. */
  name: z.string().nullable(),
});

export const approvalDeciderSchema = z.strictObject({
  userId: z.uuid(),
  name: z.string().nullable(),
});

/** One line of the approval's facts, written by the action when it was requested. */
export const approvalDetailSchema = z.strictObject({
  label: z.string(),
  value: z.string(),
});

export const approvalSchema = z.strictObject({
  id: z.uuid(),
  /** Registered action type, e.g. `test.broadcast`. */
  actionType: z.string(),
  status: approvalStatusSchema,
  title: z.string(),
  summary: z.string(),
  details: z.array(approvalDetailSchema),
  requestedBy: approvalRequesterSchema,
  /** Why the action was asked for. Always present when the AI asked. */
  reason: z.string().nullable(),
  createdAt: isoDate,
  expiresAt: isoDate,
  /** Who approved or rejected (or cancelled); null while pending and when it expired. */
  decidedBy: approvalDeciderSchema.nullable(),
  decidedAt: isoDate.nullable(),
  decisionNote: z.string().nullable(),
  /**
   * Closed because what it was asked for changed (its status is `cancelled`). Optional since day 21: always
   * sent.
   */
  stale: z.boolean().optional(),
  /** The job queued on approve (GET …/jobs/{jobId}); null otherwise. */
  jobId: z.string().nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;
export const approvalListSchema = apiListSchema(approvalSchema);
export type ApprovalList = z.infer<typeof approvalListSchema>;

export const listApprovalsQuerySchema = paginationQuerySchema.extend({
  status: approvalStatusSchema.optional(),
});
export type ListApprovalsQuery = z.input<typeof listApprovalsQuerySchema>;

const noteSchema = z.string().trim().min(1).max(1000);

/** Approve: an optional note (1–1000 characters after trimming). */
export const approveRequestSchema = z.strictObject({ note: noteSchema.optional() });
export type ApproveRequest = z.infer<typeof approveRequestSchema>;

/** Reject: a note is required (1–1000 characters after trimming). */
export const rejectRequestSchema = z.strictObject({ note: noteSchema });
export type RejectRequest = z.infer<typeof rejectRequestSchema>;
