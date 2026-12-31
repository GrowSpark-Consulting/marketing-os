/**
 * Backup and restore rehearsal on this computer (Week 10): `pnpm db:rehearse-restore`. Steps for the hosted
 * database: docs/ops/backup-and-restore.md.
 *
 * 1. Dumps the local database (pg_dump, inside the Docker container; the database is only read).
 * 2. Restores the dump into a new database with a random name.
 * 3. Compares both: rows per table, indexes, constraints, triggers and functions; then runs the hosted check
 *    (scripts/check-hosted.ts) and `prisma migrate status` on the copy.
 * 4. Drops the copy and deletes the dump, also when something failed.
 *
 * Refuses any database that is not on this computer.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const raw = process.env.DATABASE_URL;
if (raw === undefined || raw === '') throw new Error('DATABASE_URL is not set.');
const source = new URL(raw);
if (!['localhost', '127.0.0.1', '[::1]'].includes(source.hostname)) {
  throw new Error('This rehearsal runs only on a local database.');
}
const sourceName = source.pathname.slice(1);
const user = decodeURIComponent(source.username);
if (!/^[a-z0-9_]+$/i.test(sourceName) || !/^[a-z0-9_]+$/i.test(user)) {
  throw new Error('Unexpected characters in the database or user name.');
}
const copyName = `mos_restore_rehearsal_${randomBytes(4).toString('hex')}`;
const copy = new URL(source);
copy.pathname = `/${copyName}`;
const dump = `/tmp/${copyName}.dump`;

const out = (line: string) => process.stdout.write(`${line}\n`);
let failures = 0;
const check = (ok: boolean, label: string) => {
  if (!ok) failures += 1;
  out(`${ok ? 'OK  ' : 'FAIL'} ${label}`);
};

/** A command inside the PostgreSQL container of infra/docker-compose.yml. */
function inContainer(...command: string[]): void {
  const args = ['compose', '--project-directory', '.', '-f', 'infra/docker-compose.yml'];
  const result = spawnSync('docker', [...args, 'exec', '-T', 'postgres', ...command], {
    cwd: root,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`${command[0] ?? ''} failed:\n${result.stderr}`);
}

function timed<T>(label: string, run: () => T): T {
  const started = Date.now();
  const result = run();
  out(`     ${label}: ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return result;
}

async function withClient<T>(url: URL, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Rows per table, and how many objects of each kind there are. */
async function inventory(url: URL): Promise<Map<string, number>> {
  return withClient(url, async (client) => {
    const found = new Map<string, number>();
    const tables = await client.query<{ name: string }>(
      `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`,
    );
    for (const { name } of tables.rows) {
      const { rows } = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM ${pg.escapeIdentifier(name)}`,
      );
      found.set(`rows in ${name}`, Number(rows[0]?.n));
    }
    const kinds = await client.query<{ kind: string; n: string }>(
      `SELECT 'indexes' AS kind, count(*) AS n FROM pg_indexes WHERE schemaname = 'public'
       UNION ALL SELECT 'constraints', count(*) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
       UNION ALL SELECT 'triggers', count(*) FROM pg_trigger WHERE NOT tgisinternal
       UNION ALL SELECT 'functions', count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace`,
    );
    for (const { kind, n } of kinds.rows) found.set(kind, Number(n));
    return found;
  });
}

const env = { ...process.env, DATABASE_URL: copy.toString(), DIRECT_URL: copy.toString() };
const resolveFrom = createRequire(import.meta.url).resolve;

try {
  out(`Dump ${sourceName}, restore into ${copyName}`);
  const before = await inventory(source);
  timed('dump', () => {
    inContainer('pg_dump', '-U', user, '-d', sourceName, '-Fc', '-f', dump);
  });
  const after = await inventory(source);
  await withClient(source, (c) => c.query(`CREATE DATABASE ${copyName}`));
  timed('restore', () => {
    inContainer('pg_restore', '-U', user, '-d', copyName, '--exit-on-error', '--no-owner', dump);
  });

  const restored = await inventory(copy);
  // Something else may write to the local database meanwhile: such a table cannot be compared.
  const steady = [...before].filter(([key, n]) => after.get(key) === n);
  const different = steady.filter(([key, n]) => restored.get(key) !== n);
  for (const [key, n] of different) {
    out(`     ${key}: ${String(n)}, in the copy ${String(restored.get(key))}`);
  }
  const rows = [...restored].reduce((sum, [key, n]) => (key.startsWith('rows') ? sum + n : sum), 0);
  check(
    different.length === 0 && restored.size === before.size,
    `the copy is the same: ${String(steady.length)} of ${String(before.size)} counts compared, ${String(rows)} rows`,
  );

  const status = spawnSync(
    process.execPath,
    [resolveFrom('prisma/build/index.js'), 'migrate', 'status'],
    { cwd: packageDir, env, encoding: 'utf8' },
  );
  check(status.status === 0, 'every migration is in the copy');
  // Supabase's own search path has `extensions` in it (D8). Local Docker has not, and the app needs neither.
  const asHosted = new URL(copy);
  asHosted.searchParams.set('options', '-c search_path="$user",public,extensions');
  const hosted = spawnSync(
    process.execPath,
    [resolveFrom('tsx/cli'), fileURLToPath(new URL('check-hosted.ts', import.meta.url))],
    {
      cwd: packageDir,
      env: { ...env, DATABASE_URL: asHosted.toString(), DIRECT_URL: asHosted.toString() },
      encoding: 'utf8',
    },
  );
  out(hosted.stdout.trimEnd());
  check(hosted.status === 0, 'pnpm db:check-hosted passes on the copy');
} catch (error) {
  check(false, (error as Error).message);
} finally {
  await withClient(source, (c) => c.query(`DROP DATABASE IF EXISTS ${copyName} WITH (FORCE)`));
  inContainer('rm', '-f', dump);
  out('The copy and the dump are deleted.');
}
out(failures === 0 ? 'Rehearsal passed.' : `Rehearsal failed: ${String(failures)} problem(s).`);
process.exitCode = failures === 0 ? 0 : 1;
