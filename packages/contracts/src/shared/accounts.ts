/**
 * Sign-in, businesses, members and invitations (Week 1 plan day 3). Request schemas validate input
 * (CLAUDE.md rule 10); response schemas are strict, so no extra field can leak.
 *
 * Auth: every route here needs `Authorization: Bearer <session token>` (D1).
 *
 * GET    /api/v1/me                                                 → meResponseSchema
 * POST   /api/v1/businesses                     createBusinessRequestSchema → 201 businessSchema
 * GET    /api/v1/businesses/{businessId}                            → businessSchema         (any member)
 * PATCH  /api/v1/businesses/{businessId}        updateBusinessRequestSchema → businessSchema (Owner, Admin)
 * GET    /api/v1/businesses/{businessId}/members        ?cursor&limit → memberListSchema     (any member)
 * PATCH  /api/v1/businesses/{businessId}/members/{memberId}  updateMemberRequestSchema → memberSchema (Owner, Admin)
 * DELETE /api/v1/businesses/{businessId}/members/{memberId}  → 204                          (Owner, Admin)
 * POST   /api/v1/businesses/{businessId}/invitations    createInvitationRequestSchema → 201 invitationSchema (Owner, Admin)
 * GET    /api/v1/businesses/{businessId}/invitations    ?cursor&limit&status → invitationListSchema (any member)
 * DELETE /api/v1/businesses/{businessId}/invitations/{invitationId} → 204                  (Owner, Admin)
 * POST   /api/v1/invitations/accept             acceptInvitationRequestSchema → acceptInvitationResponseSchema
 *
 * Invitation link (in the email only): `<web app>/invitations/accept#token=<token>`. The web app reads
 * the token from the URL fragment (never sent to a server) and POSTs it to /invitations/accept.
 *
 * Another business's ID, member or invitation answers 404 NOT_FOUND with no data (CLAUDE.md rule 4).
 * 403 FORBIDDEN carries `details.reason` where the client can act on it, see FORBIDDEN_REASONS;
 * 409 CONFLICT carries `details.reason`, see CONFLICT_REASONS.
 */
import { z } from 'zod';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { roleSchema } from './context.js';

// ---- Reasons in error details --------------------------------------------------------------------

export const FORBIDDEN_REASONS = [
  /** The action needs a sign-in within the last 10 minutes: sign in again, then retry. */
  'reauth_required',
  /** The role may not do this (e.g. an Admin changing an Owner, inviting above one's own role). */
  'role_not_allowed',
  /** The signed-in email is not the invited email. */
  'email_mismatch',
] as const;
export const forbiddenReasonSchema = z.enum(FORBIDDEN_REASONS);
export type ForbiddenReason = z.infer<typeof forbiddenReasonSchema>;

export const CONFLICT_REASONS = [
  'last_owner',
  'already_member',
  'invitation_pending',
  'invitation_expired',
  'invitation_used',
  'invitation_revoked',
  /** Two changes to the same business at once; retry. */
  'concurrent_change',
] as const;
export const conflictReasonSchema = z.enum(CONFLICT_REASONS);
export type ConflictReason = z.infer<typeof conflictReasonSchema>;

/** `details` of a 403 with `reason: reauth_required`. */
export const reauthRequiredDetailsSchema = z.strictObject({
  reason: z.literal('reauth_required'),
  maxAgeMinutes: z.int().positive(),
});

// ---- Field schemas ---------------------------------------------------------------------------------

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function isValidLocale(value: string): boolean {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

export const businessNameSchema = z.string().trim().min(1).max(100);
/** IANA time zone, e.g. Asia/Kolkata (CLAUDE.md rule 15). */
export const timezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, { error: 'Unknown time zone' });
/** ISO 4217 code, upper case, e.g. INR (CLAUDE.md rule 16). */
export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/)
  .refine((value) => CURRENCIES.has(value), { error: 'Unknown currency' });
/** BCP 47 language tag, e.g. en-IN. */
export const localeSchema = z
  .string()
  .min(2)
  .max(35)
  .refine(isValidLocale, { error: 'Invalid locale' });
/** ISO 3166-1 alpha-2, upper case. */
export const countrySchema = z.string().regex(/^[A-Z]{2}$/);
/** Lower-cased before it is stored or compared. */
export const emailSchema = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((value) => value.toLowerCase());

// ---- /me -------------------------------------------------------------------------------------------

export const userProfileSchema = z.strictObject({
  id: uuid,
  email: z.string(),
  name: z.string().nullable(),
});
export type UserProfile = z.infer<typeof userProfileSchema>;

export const myBusinessSchema = z.strictObject({
  id: uuid,
  name: z.string(),
  slug: z.string(),
  role: roleSchema,
  /**
   * Week 5: its deletion is scheduled (business-deletion.ts). Only Owners still see such a business; every route of it
   * but …/deletion answers 403. Absent otherwise.
   */
  deletion: z.strictObject({ dueAt: isoDate }).optional(),
});
export type MyBusiness = z.infer<typeof myBusinessSchema>;

export const meResponseSchema = z.strictObject({
  user: userProfileSchema,
  businesses: z.array(myBusinessSchema),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

// ---- Businesses ------------------------------------------------------------------------------------

export const createBusinessRequestSchema = z.strictObject({
  name: businessNameSchema,
  timezone: timezoneSchema.optional(),
  currency: currencySchema.optional(),
  locale: localeSchema.optional(),
  country: countrySchema.optional(),
});
export type CreateBusinessRequest = z.infer<typeof createBusinessRequestSchema>;

export const updateBusinessRequestSchema = z
  .strictObject({
    name: businessNameSchema.optional(),
    timezone: timezoneSchema.optional(),
    currency: currencySchema.optional(),
    locale: localeSchema.optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    error: 'Send at least one field to change',
  });
export type UpdateBusinessRequest = z.infer<typeof updateBusinessRequestSchema>;

export const businessSchema = z.strictObject({
  id: uuid,
  name: z.string(),
  slug: z.string(),
  timezone: z.string(),
  currency: z.string(),
  locale: z.string(),
  country: z.string(),
  status: z.enum(['active', 'suspended']),
  autonomyLevel: z.enum(['manual', 'assist', 'autopilot']),
  /** The signed-in user's role in this business. */
  role: roleSchema,
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type BusinessResponse = z.infer<typeof businessSchema>;

// ---- Members ---------------------------------------------------------------------------------------

export const memberSchema = z.strictObject({
  /** The membership ID (used in /members/{memberId}). */
  id: uuid,
  userId: uuid,
  email: z.string(),
  name: z.string().nullable(),
  role: roleSchema,
  joinedAt: isoDate,
});
export type Member = z.infer<typeof memberSchema>;
export const memberListSchema = apiListSchema(memberSchema);

export const listMembersQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
});

export const updateMemberRequestSchema = z.strictObject({ role: roleSchema });
export type UpdateMemberRequest = z.infer<typeof updateMemberRequestSchema>;

// ---- Invitations -----------------------------------------------------------------------------------

export const INVITATION_STATUSES = ['pending', 'accepted', 'revoked', 'expired'] as const;
export const invitationStatusSchema = z.enum(INVITATION_STATUSES);
export type InvitationStatus = z.infer<typeof invitationStatusSchema>;

export const createInvitationRequestSchema = z.strictObject({
  email: emailSchema,
  role: roleSchema,
});
export type CreateInvitationRequest = z.infer<typeof createInvitationRequestSchema>;

/** Never contains the token: it is only sent in the invitation email. */
export const invitationSchema = z.strictObject({
  id: uuid,
  email: z.string(),
  role: roleSchema,
  status: invitationStatusSchema,
  expiresAt: isoDate,
  acceptedAt: isoDate.nullable(),
  revokedAt: isoDate.nullable(),
  invitedByUserId: uuid,
  createdAt: isoDate,
});
export type InvitationResponse = z.infer<typeof invitationSchema>;
export const invitationListSchema = apiListSchema(invitationSchema);

export const listInvitationsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
  status: invitationStatusSchema.optional(),
});

/** `<invitation id>.<43 base64url characters = 32 random bytes>`. */
export const INVITATION_TOKEN_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/;

export const acceptInvitationRequestSchema = z.strictObject({
  token: z.string().regex(INVITATION_TOKEN_PATTERN, { error: 'Invalid invitation token' }),
});
export type AcceptInvitationRequest = z.infer<typeof acceptInvitationRequestSchema>;

/** The business the user just joined, as in GET /me. */
export const acceptInvitationResponseSchema = myBusinessSchema;
