/**
 * Database rows → API shapes. Each mapper names every field it sends, so a new column never leaks
 * by accident; the strict response schemas check it again (http.ts).
 */
import type {
  BusinessResponse,
  InvitationResponse,
  InvitationStatus,
  Member,
  Role,
} from '@marketing-os/contracts';
import type { Business, Invitation, Membership, User } from '@marketing-os/db';

export function toBusinessResponse(business: Business, role: Role): BusinessResponse {
  return {
    id: business.id,
    name: business.name,
    slug: business.slug,
    timezone: business.timezone,
    currency: business.currency,
    locale: business.locale,
    country: business.country,
    status: business.status,
    autonomyLevel: business.autonomyLevel,
    role,
    createdAt: business.createdAt.toISOString(),
    updatedAt: business.updatedAt.toISOString(),
  };
}

export function toMember(
  membership: Pick<Membership, 'id' | 'userId' | 'role' | 'createdAt'> & {
    user: Pick<User, 'email' | 'name'>;
  },
): Member {
  return {
    id: membership.id,
    userId: membership.userId,
    email: membership.user.email,
    name: membership.user.name,
    role: membership.role,
    joinedAt: membership.createdAt.toISOString(),
  };
}

export function invitationStatus(
  invitation: Pick<Invitation, 'acceptedAt' | 'revokedAt' | 'expiresAt'>,
  now: Date,
): InvitationStatus {
  if (invitation.acceptedAt !== null) return 'accepted';
  if (invitation.revokedAt !== null) return 'revoked';
  if (invitation.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'pending';
}

export function toInvitationResponse(invitation: Invitation, now: Date): InvitationResponse {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    status: invitationStatus(invitation, now),
    expiresAt: invitation.expiresAt.toISOString(),
    acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
    revokedAt: invitation.revokedAt?.toISOString() ?? null,
    invitedByUserId: invitation.invitedByUserId,
    createdAt: invitation.createdAt.toISOString(),
  };
}
