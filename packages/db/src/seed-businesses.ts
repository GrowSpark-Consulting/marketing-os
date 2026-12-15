/**
 * Business A and Business B: the two test businesses used by every isolation test (Week 1 plan
 * day 2) and created by the seed script (`pnpm db:seed`). Fixed UUID v7 values so tests and local
 * data agree. INTERNAL to packages/db.
 */
import type { PrismaClient } from './client.js';

export const BUSINESS_A = {
  id: '01980000-0000-7000-8000-00000000000a',
  name: 'Business A',
  slug: 'test-business-a',
} as const;

export const BUSINESS_B = {
  id: '01980000-0000-7000-8000-00000000000b',
  name: 'Business B',
  slug: 'test-business-b',
} as const;

/**
 * Creates Business A and Business B, or resets their name, slug and status if they exist (so an
 * earlier test cannot leave them changed). Safe to run repeatedly.
 */
export async function seedTestBusinesses(prisma: PrismaClient): Promise<void> {
  for (const business of [BUSINESS_A, BUSINESS_B]) {
    await prisma.business.upsert({
      where: { id: business.id },
      create: { ...business },
      update: { name: business.name, slug: business.slug, status: 'active', deletedAt: null },
    });
  }
}
