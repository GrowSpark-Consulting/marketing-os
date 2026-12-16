/**
 * The application's database handle. Owns the raw Prisma client and hands out only tenant-scoped
 * clients, so code outside packages/db never holds the raw client (CLAUDE.md rule 3).
 */
import { createPrismaClient, type PrismaClientOptions } from './client.js';
import { forBusiness, type TenantClient } from './tenant.js';

export interface Database {
  /** A client that can only see and change this business's data. Throws if the ID is not a UUID. */
  forBusiness(businessId: string): TenantClient;
  close(): Promise<void>;
}

export type DatabaseOptions = PrismaClientOptions;

export function createDatabase(options: DatabaseOptions): Database {
  const prisma = createPrismaClient(options);
  return {
    forBusiness: (businessId) => forBusiness(prisma, businessId),
    close: () => prisma.$disconnect(),
  };
}
