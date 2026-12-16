/**
 * Prisma CLI configuration (Prisma 7). Used by `prisma generate`, `prisma migrate …` and `prisma db seed`.
 *
 * Prisma 7 does not read .env files, so this file loads the repository's root .env. Variables that
 * are already set (shell, CI) win over .env.
 *
 * The CLI connects with DIRECT_URL: on Supabase that is the direct or session-pooler connection,
 * which migrations need. The app connects with the pooled DATABASE_URL through the driver adapter
 * (src/client.ts). Locally both point at Docker. See docs/decisions/D8-database-and-redis-hosting.md.
 */
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'prisma/config';

loadDotenv({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

const directUrl = process.env.DIRECT_URL;

export default defineConfig({
  schema: 'prisma/schema',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  // `prisma generate` needs no database. Migrate commands fail with a clear Prisma error when
  // DIRECT_URL is missing; there is deliberately no fallback to the pooled DATABASE_URL.
  ...(directUrl === undefined || directUrl === '' ? {} : { datasource: { url: directUrl } }),
});
