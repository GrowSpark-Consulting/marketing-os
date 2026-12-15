/**
 * Runs a Prisma CLI command only against a local database.
 * Used by `db:migrate` (prisma migrate dev), `db:reset` (prisma migrate reset) and `db:seed`, which must never
 * touch staging or production (CLAUDE.md rule 17; staging and production use `db:deploy` only).
 *
 * Usage: tsx scripts/local-only.ts <prisma arguments…>
 * Works the same in PowerShell, cmd and Git Bash: no shell is involved.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';

loadDotenv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function refuse(reason: string): never {
  process.stderr.write(
    `Refusing to run: ${reason}\nThis command is for the local database only.\n`,
  );
  process.exit(1);
}

const appEnv = process.env.APP_ENV ?? 'local';
if (appEnv !== 'local') refuse(`APP_ENV is "${appEnv}", not "local".`);
if (process.env.NODE_ENV === 'production') refuse('NODE_ENV is "production".');

const directUrl = process.env.DIRECT_URL;
if (directUrl === undefined || directUrl === '')
  refuse('DIRECT_URL is not set (see .env.example).');

let host: string;
try {
  host = new URL(directUrl).hostname;
} catch {
  refuse('DIRECT_URL is not a valid URL.');
}
// Only the host name is printed, never the URL (it contains the password).
if (!LOCAL_HOSTS.has(host)) refuse(`DIRECT_URL points at "${host}", not at localhost.`);

const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const result = spawnSync(process.execPath, [prismaCli, ...process.argv.slice(2)], {
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
