/**
 * @marketing-os/db: the only package allowed to talk to PostgreSQL directly (CLAUDE.md rule 3).
 *
 * Prisma 7 with a multi-file schema in prisma/schema/ (a-*.prisma: Developer A, b-*.prisma:
 * Developer B). The raw Prisma client stays inside this package.
 */
import { createPrismaClient } from './client.js';

export { createDatabase, type Database, type DatabaseOptions } from './database.js';
export { classifyDatabaseError, isTransactionConflict, type DatabaseErrorKind } from './errors.js';
export {
  DEFAULT_BUSINESS_SETTINGS_KEY,
  LAST_SEEN_REFRESH_MS,
  type CreationTrace,
  type IdentityStore,
  type NewBusiness,
  type SignedInIdentity,
  type UserBusiness,
} from './identity.js';
export {
  WRITABLE_PLATFORM_SETTINGS,
  type ActionPolicyRow,
  type AiTaskConfig,
  type PlatformStore,
  type WritablePlatformSetting,
} from './platform.js';
export type { ConsentAuditStore, ConsentRecordCount } from './consent-audit.js';
export type { MetricsRollupStore } from './metrics-rollup.js';
export type { AiUsageStore, DailyCredits } from './ai-usage.js';
export {
  BRAIN_EMBEDDING_DIMENSIONS,
  BrainMemoryError,
  type BrainChunkHash,
  type BrainChunkMatch,
  type BrainMemoryStore,
  type NewBrainChunk,
} from './brain-memory.js';
export {
  businessIdempotencyStore,
  IDEMPOTENCY_LOCK_MS,
  IDEMPOTENCY_TTL_MS,
  type IdempotencyClaim,
  type IdempotencyStore,
  type UserIdempotencyStore,
} from './idempotency.js';
export { personSections } from './business-data/index.js';
export { normaliseDomain, normaliseHost } from './host-name.js';
export { JSON_VALUE_MISSING } from './json.js';
export { APPEND_ONLY_MODELS, TenantIsolationError, type TenantClient } from './tenant.js';
export { readWithoutJit, runSerializable, type TenantTransaction } from './transactions.js';
// Model types and enums only: never the PrismaClient class or the generated client module.
export type {
  ActivityLog,
  BrainAudience,
  BrainBrochure,
  BrainDraft,
  BrainFieldWrite,
  BrainFoundItem,
  BrainOffer,
  BrainService,
  BrainSourceText,
  BrainWebsiteScan,
  BusinessBrain,
  BusinessOnboarding,
  AiUsage,
  Ad,
  AdCreative,
  AdMetricsDaily,
  AdSet,
  Approval,
  Business,
  BusinessSetting,
  Campaign,
  CampaignDraft,
  ConnectedAccount,
  ConnectedAsset,
  Contact,
  ContactConsent,
  ContactCustomField,
  ContactDuplicate,
  ContactEvent,
  ContactExport,
  ContactImport,
  ContactImportIssue,
  ContactTag,
  ContactTagLink,
  ContactSegment,
  ContactTouch,
  DomainClaim,
  FeatureFlag,
  Invitation,
  EventDelivery,
  LeadForm,
  Membership,
  MetaConnectState,
  MetaDataDeletion,
  MetaAdVideo,
  MetaLead,
  MetaLeadPayload,
  Notification,
  OutboxEvent,
  ScheduledTask,
  SegmentSnapshot,
  User,
  WebhookEvent,
  WebsiteLead,
} from './generated/prisma/client.js';
export {
  ActorType,
  AdMetricsLevel,
  AiCapability,
  AiTier,
  ApprovalStatus,
  AutonomyLevel,
  BrainBrochureStatus,
  BrainDraftStatus,
  BrainFoundConfidence,
  BrainItemStatus,
  BrainScanState,
  BrainSource,
  BusinessStatus,
  ConnectedAssetKind,
  ConnectionReconnectReason,
  ConnectionStatus,
  ConsentChannel,
  ConsentSource,
  ConsentStatus,
  ContactDuplicateStatus,
  ContactExportStatus,
  ContactImportMatchRule,
  ContactImportStatus,
  ContactSource,
  CustomFieldType,
  DomainClaimStatus,
  LeadStatus,
  MembershipRole,
  MembershipStatus,
  MetaDataDeletionKind,
  MetaDataDeletionStatus,
  ScheduledTaskStatus,
  SecretKind,
  SecretStatus,
  TouchSource,
} from './generated/prisma/enums.js';

export interface DatabaseProbe {
  /** Resolves when `SELECT 1` succeeds within the timeout; rejects otherwise. */
  check(): Promise<void>;
  close(): Promise<void>;
}

export interface DatabaseProbeOptions {
  /** Maximum time for connecting and running the check. Default 2000 ms. */
  timeoutMs?: number;
}

/**
 * Readiness probe for /api/v1/ready. It has its own one-connection Prisma client so that a busy
 * application pool cannot hide a database outage, and a hanging database cannot block the probe
 * beyond the timeout.
 */
export function createDatabaseProbe(
  connectionString: string,
  options: DatabaseProbeOptions = {},
): DatabaseProbe {
  const timeoutMs = options.timeoutMs ?? 2000;
  const prisma = createPrismaClient({
    connectionString,
    poolMax: 1,
    connectionTimeoutMs: timeoutMs,
    queryTimeoutMs: timeoutMs,
  });

  return {
    async check() {
      await prisma.$queryRaw`SELECT 1`;
    },
    async close() {
      await prisma.$disconnect();
    },
  };
}
