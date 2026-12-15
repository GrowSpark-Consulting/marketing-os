/**
 * Local seed: Business A and Business B, the two test businesses used by every isolation test.
 * Run with `pnpm db:seed` (local database only; Prisma 7 never seeds automatically).
 */
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { createPrismaClient } from '../src/client.js';
import { BUSINESS_A, BUSINESS_B, seedTestBusinesses } from '../src/seed-businesses.js';

loadDotenv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });

const connectionString = process.env.DATABASE_URL;
if (connectionString === undefined || connectionString === '') {
  process.stderr.write('DATABASE_URL is not set (see .env.example).\n');
  process.exit(1);
}

const prisma = createPrismaClient({ connectionString });
try {
  await seedTestBusinesses(prisma);
  process.stdout.write(
    `Seeded ${BUSINESS_A.name} (${BUSINESS_A.id}) and ${BUSINESS_B.name} (${BUSINESS_B.id}).\n`,
  );
} finally {
  await prisma.$disconnect();
}
