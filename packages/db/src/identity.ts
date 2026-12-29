/**
 * The identity store: the few operations that cannot run inside one business's tenant client,
 * because no business is known yet or because they span the signed-in user's own businesses
 * (Week 1 plan day 3). INTERNAL raw-client code in packages/db, like queryRawForBusiness (rule 3).
 *
 * Each function is narrow on purpose:
 * - users is a global table (docs/global-tables.md): syncUser and getUser read and write it.
 * - listBusinessesForUser reads memberships across businesses, always filtered by the user's own ID,
 *   so it can only return businesses where that user has an active membership.
 * - createBusinessWithOwner creates the tenant root, the Owner membership, the default settings and
 *   the `business.created` activity entry in one transaction; there is no business context before
 *   the business exists.
 * - findInvitationBusinessId returns only the business ID of an invitation (by its primary key), so
 *   accepting an invitation can then run inside that business's tenant client.
 *
 * Everything else about memberships and invitations goes through the tenant client (ctx.db).
 */
import type { PrismaClient } from './client.js';
import {
  Prisma,
  type Business,
  type MembershipRole,
  type User,
} from './generated/prisma/client.js';
import { normaliseBusinessId } from './tenant.js';

/** Who the sign-in adapter says the person is. */
export interface SignedInIdentity {
  provider: string;
  providerUserId: string;
  /** Verified primary email; stored lower-cased. */
  email: string;
  name: string | null;
}

export interface UserBusiness {
  businessId: string;
  name: string;
  slug: string;
  role: MembershipRole;
  /** Its deletion is scheduled for then (D36); such a business is listed for its Owners only. */
  deletionDueAt: Date | null;
}

/** Where a business creation came from, for its activity entry (CLAUDE.md rule 18). */
export interface CreationTrace {
  /** The request ID (X-Request-Id). */
  requestId: string;
  correlationId: string;
}

export interface NewBusiness {
  name: string;
  slug: string;
  timezone?: string;
  currency?: string;
  locale?: string;
  country?: string;
}

/**
 * The platform setting that holds the business_settings rows every new business starts with, as a
 * JSON object of key → value. Data, not code (CLAUDE.md rule 7): change it without a deploy.
 */
export const DEFAULT_BUSINESS_SETTINGS_KEY = 'business.default_settings';

/**
 * The platform setting with the ready segments of a new business (D35): `[{ key, name, rules }]`. They are copied, so
 * a business can change its own.
 */
export const SEGMENT_PRESETS_KEY = 'contacts.segment_presets';

function presetRows(value: unknown, businessId: string): Prisma.ContactSegmentCreateManyInput[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((preset: unknown) => {
    const { key, name, rules } = (preset ?? {}) as Record<string, unknown>;
    if (typeof key !== 'string' || typeof name !== 'string' || typeof rules !== 'object') return [];
    if (rules === null) return [];
    return [
      {
        businessId,
        name,
        nameKey: name.toLowerCase(),
        rules,
        presetKey: key,
        createdByType: 'system' as const,
      },
    ];
  });
}

/** last_seen_at is refreshed at most this often, so authentication does not write on every request. */
export const LAST_SEEN_REFRESH_MS = 5 * 60 * 1000;

export interface IdentityStore {
  /** Creates or updates the users row for a signed-in identity; returns it. */
  syncUser(identity: SignedInIdentity, now?: Date): Promise<User>;
  getUser(userId: string): Promise<User | null>;
  /** Businesses (not soft-deleted) where the user has an active membership, oldest first. */
  listBusinessesForUser(userId: string): Promise<UserBusiness[]>;
  /**
   * Business + Owner membership + default settings + ready segments + the `business.created` activity entry, in one
   * transaction. `trace` is the request that asked for it (default: a direct call, e.g. a test).
   */
  createBusinessWithOwner(
    userId: string,
    business: NewBusiness,
    trace?: CreationTrace,
  ): Promise<Business>;
  /** The business of an invitation, or null. Nothing else about the invitation is returned here. */
  findInvitationBusinessId(invitationId: string): Promise<string | null>;
}

const DIRECT_CALL: CreationTrace = { requestId: 'direct-call', correlationId: 'direct-call' };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export function createIdentityStore(prisma: PrismaClient): IdentityStore {
  const findByProvider = (identity: SignedInIdentity) =>
    prisma.user.findUnique({
      where: {
        provider_providerUserId: {
          provider: identity.provider,
          providerUserId: identity.providerUserId,
        },
      },
    });

  return {
    async syncUser(identity, now = new Date()) {
      const email = identity.email.trim().toLowerCase();
      let user = await findByProvider(identity);
      if (user === null) {
        try {
          return await prisma.user.create({
            data: {
              provider: identity.provider,
              providerUserId: identity.providerUserId,
              email,
              name: identity.name,
              lastSeenAt: now,
            },
          });
        } catch (error) {
          // Two first requests of the same person at once: the other one created the row.
          if (!isUniqueViolation(error)) throw error;
          user = await findByProvider(identity);
          if (user === null) throw error;
        }
      }
      const stale =
        user.lastSeenAt === null ||
        now.getTime() - user.lastSeenAt.getTime() >= LAST_SEEN_REFRESH_MS;
      if (user.email === email && user.name === identity.name && !stale) return user;
      return prisma.user.update({
        where: { id: user.id },
        data: { email, name: identity.name, lastSeenAt: now },
      });
    },

    async getUser(userId) {
      if (!UUID_PATTERN.test(userId)) return null;
      return prisma.user.findUnique({ where: { id: userId } });
    },

    async listBusinessesForUser(userId) {
      if (!UUID_PATTERN.test(userId)) return [];
      const memberships = await prisma.membership.findMany({
        where: {
          userId,
          status: 'active',
          business: { deletedAt: null },
          // A business that is being deleted (D36) is there for its Owners only: they can still cancel.
          OR: [{ role: 'owner' }, { business: { deletionDueAt: null } }],
        },
        select: {
          role: true,
          business: { select: { id: true, name: true, slug: true, deletionDueAt: true } },
        },
        orderBy: { createdAt: 'asc' },
      });
      return memberships.map((m) => ({
        businessId: m.business.id,
        name: m.business.name,
        slug: m.business.slug,
        role: m.role,
        deletionDueAt: m.business.deletionDueAt,
      }));
    },

    async createBusinessWithOwner(userId, input, trace = DIRECT_CALL) {
      return prisma.$transaction(async (tx) => {
        const defaults = await tx.platformSetting.findUnique({
          where: { key: DEFAULT_BUSINESS_SETTINGS_KEY },
        });
        const presets = await tx.platformSetting.findUnique({
          where: { key: SEGMENT_PRESETS_KEY },
        });
        const business = await tx.business.create({ data: { ...input } });
        // Every business starts with its empty Brain (Week 2 plan day 8; D17).
        await tx.businessBrain.create({ data: { businessId: business.id } });
        const membership = await tx.membership.create({
          data: { businessId: business.id, userId, role: 'owner', status: 'active' },
          select: { id: true },
        });
        // Rule 18: the first entry of every business's activity log, written with the business.
        await tx.activityLog.create({
          data: {
            businessId: business.id,
            actorType: 'user',
            actorUserId: userId,
            action: 'business.created',
            entityType: 'business',
            entityId: business.id,
            requestId: trace.requestId,
            correlationId: trace.correlationId,
            metadata: { name: business.name, ownerMembershipId: membership.id },
          },
        });
        const value = defaults?.value;
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
          const rows = Object.entries(value).map(([key, setting]) => ({
            businessId: business.id,
            key,
            // A JSON value read from the database is valid JSON input again.
            value: setting === null ? Prisma.JsonNull : (setting as Prisma.InputJsonValue),
          }));
          if (rows.length > 0) await tx.businessSetting.createMany({ data: rows });
        }
        const segments = presetRows(presets?.value, business.id);
        if (segments.length > 0) await tx.contactSegment.createMany({ data: segments });
        return business;
      });
    },

    async findInvitationBusinessId(invitationId) {
      if (!UUID_PATTERN.test(invitationId)) return null;
      const invitation = await prisma.invitation.findUnique({
        where: { id: invitationId },
        select: { businessId: true },
      });
      return invitation === null ? null : normaliseBusinessId(invitation.businessId);
    },
  };
}
