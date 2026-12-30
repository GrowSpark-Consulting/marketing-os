/**
 * The application's database handle. Owns the raw Prisma client and hands out only tenant-scoped
 * clients, so code outside packages/db never holds the raw client (CLAUDE.md rule 3).
 */
import { createAiUsageStore, type AiUsageStore } from './ai-usage.js';
import { createBrainMemoryStore, type BrainMemoryStore } from './brain-memory.js';
import { createPrismaClient, type PrismaClient, type PrismaClientOptions } from './client.js';
import { createConsentAuditStore, type ConsentAuditStore } from './consent-audit.js';
import { createIdentityStore, type IdentityStore } from './identity.js';
import { createUserIdempotencyStore, type UserIdempotencyStore } from './idempotency.js';
import { createMetricsRollupStore, type MetricsRollupStore } from './metrics-rollup.js';
import { createPlatformStore, type PlatformStore } from './platform.js';
import { forBusiness, type TenantClient } from './tenant.js';

export interface Database {
  /** A client that can only see and change this business's data. Throws if the ID is not a UUID. */
  forBusiness(businessId: string): TenantClient;
  /** Users, the signed-in user's businesses, business creation and invitation lookup (identity.ts). */
  identity: IdentityStore;
  /** Global AI tasks, models and platform settings (platform.ts). No business data. */
  platform: PlatformStore;
  /** AI usage totals by local day for one business (ai-usage.ts). */
  aiUsage: AiUsageStore;
  /** The counts of the consent audit for one business (consent-audit.ts). */
  consentAudit: ConsentAuditStore;
  /** The daily numbers of leads and customers of one business (metrics-rollup.ts; D45). */
  metricsRollup: MetricsRollupStore;
  /** Brain search memory: chunk inserts and vector search for one business (brain-memory.ts). */
  brainMemory: BrainMemoryStore;
  /** Idempotency-Key storage for routes that run before any business exists (D15). */
  userIdempotency: UserIdempotencyStore;
  close(): Promise<void>;
}

export type DatabaseOptions = PrismaClientOptions;

/**
 * Each Database's raw client, kept out of the object itself so nothing outside packages/db can reach
 * it. Read only by the vault store (vault-store.ts, D13).
 */
const clients = new WeakMap<Database, PrismaClient>();

/** INTERNAL to packages/db. */
export function databaseClientOf(database: Database): PrismaClient {
  const prisma = clients.get(database);
  if (prisma === undefined) throw new Error('Not a database created by createDatabase.');
  return prisma;
}

export function createDatabase(options: DatabaseOptions): Database {
  const prisma = createPrismaClient(options);
  const database: Database = Object.freeze({
    forBusiness: (businessId: string) => forBusiness(prisma, businessId),
    identity: createIdentityStore(prisma),
    platform: createPlatformStore(prisma),
    aiUsage: createAiUsageStore(prisma),
    consentAudit: createConsentAuditStore(prisma),
    metricsRollup: createMetricsRollupStore(prisma),
    brainMemory: createBrainMemoryStore(prisma),
    userIdempotency: createUserIdempotencyStore(prisma),
    close: () => prisma.$disconnect(),
  });
  clients.set(database, prisma);
  return database;
}
