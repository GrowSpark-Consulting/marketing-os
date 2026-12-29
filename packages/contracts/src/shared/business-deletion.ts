/**
 * Deleting a whole business (V1 plan 9.6; D36). Owner only, with a recent sign-in.
 *
 * Base: /api/v1/businesses/{businessId}
 * GET    …/deletion           → businessDeletionSchema          (any member; also while it is scheduled)
 * POST   …/deletion           → 202 businessDeletionSchema      (Owner + recent sign-in; Idempotency-Key; no body)
 * POST   …/deletion/cancel    → businessDeletionSchema          (Owner + recent sign-in; no body)
 *
 * Asking for it locks the business at once: every other route of it answers 403 FORBIDDEN with `details`
 * businessLockedDetailsSchema, for every member. No job runs, all ads are paused, Facebook is disconnected and stored
 * tokens are destroyed. After the grace period (`graceDays`, normally 7) everything is deleted for good. Until then an
 * Owner can cancel. After a cancel the business works again, but the ads stay paused and Facebook must be connected
 * again. Owners get an email when it is scheduled, cancelled and done.
 *
 * GET /me lists a locked business only for its Owners, with `deletion` (accounts.ts); others no longer see it.
 *
 * Errors: 403 `role_not_allowed`, `reauth_required`; 404; 409 with BUSINESS_DELETION_CONFLICT_REASONS.
 */
import { z } from 'zod';

const isoDate = z.iso.datetime({ offset: false });

/** `details.reason` of the 403 of every route of a locked business. */
export const BUSINESS_LOCKED_REASON = 'business_deletion_scheduled';
export const businessLockedDetailsSchema = z.strictObject({
  reason: z.literal(BUSINESS_LOCKED_REASON),
  /** When everything is deleted. */
  dueAt: isoDate,
});

export const BUSINESS_DELETION_CONFLICT_REASONS = [
  'deletion_already_scheduled',
  /** Cancel: nothing is scheduled. */
  'deletion_not_scheduled',
  /** Cancel: too late, the data is being deleted. */
  'deletion_started',
] as const;

export const BUSINESS_DELETION_STATUSES = ['none', 'scheduled', 'deleting'] as const;

export const businessDeletionSchema = z.strictObject({
  status: z.enum(BUSINESS_DELETION_STATUSES),
  requestedAt: isoDate.nullable(),
  /** When everything is deleted. */
  dueAt: isoDate.nullable(),
  /** How many days an Owner has to change their mind. Show it before asking. */
  graceDays: z.int().positive(),
});
export type BusinessDeletion = z.infer<typeof businessDeletionSchema>;
