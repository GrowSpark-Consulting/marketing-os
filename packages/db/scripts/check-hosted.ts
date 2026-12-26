/**
 * Read-only check of a hosted database (Supabase), day 7: `pnpm db:check-hosted`.
 * Run it on the API service's shell on Render, or locally with the staging URLs in your shell.
 * Prints facts, never credentials, and exits 1 if a check fails:
 *
 * - both connections (DATABASE_URL: the app's, DIRECT_URL: migrations) work and use TLS (except on
 *   localhost);
 * - the connected role (super user? BYPASSRLS?) and the search path (D10);
 * - `vector` is installed (on Supabase in the `extensions` schema) and a vector cast works (D8);
 * - every migration is applied and none failed;
 * - the platform reference data the migrations seed is there (platform_settings, ai_model_defaults,
 *   ai_feature_tiers: counts only; infra/new-instance.md step "Reference data");
 * - the Data API roles (anon, authenticated, service_role) have no privilege on our tables (D10).
 */
import { fileURLToPath } from 'node:url';
import pg from 'pg';

// Relative paths in the connection strings (sslrootcert=infra/certs/…) are relative to the
// repository root, where the API and worker run on Render.
process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));

const DATA_API_ROLES = ['anon', 'authenticated', 'service_role'];
let failures = 0;

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}
function check(ok: boolean, label: string, detail = ''): void {
  if (!ok) failures += 1;
  out(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail === '' ? '' : `: ${detail}`}`);
}
function isLocal(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

async function connect(name: string, url: string | undefined): Promise<pg.Client | undefined> {
  if (url === undefined || url === '') {
    check(false, `${name} is set`);
    return undefined;
  }
  const target = new URL(url);
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
  } catch (error) {
    // The driver's message names host and user, never the password.
    check(false, `${name} connects (${target.hostname}:${target.port})`, (error as Error).message);
    return undefined;
  }
  const info = await client.query<{
    usr: string;
    super: boolean;
    bypass: boolean;
    version: string;
    ssl: boolean | null;
    path: string;
  }>(
    `SELECT current_user AS usr, r.rolsuper AS super, r.rolbypassrls AS bypass,
            current_setting('server_version') AS version, s.ssl, current_setting('search_path') AS path
       FROM pg_roles r LEFT JOIN pg_stat_ssl s ON s.pid = pg_backend_pid()
      WHERE r.rolname = current_user`,
  );
  const row = info.rows[0];
  check(true, `${name} connects (${target.hostname}:${target.port})`);
  if (row !== undefined) {
    out(
      `     role ${row.usr}, superuser ${row.super}, bypassrls ${row.bypass}, PostgreSQL ${row.version}`,
    );
    out(`     search_path ${row.path}`);
    check(row.ssl === true || isLocal(target.hostname), `${name} uses TLS`, String(row.ssl));
  }
  return client;
}

const app = await connect('DATABASE_URL', process.env.DATABASE_URL);
const direct = await connect('DIRECT_URL', process.env.DIRECT_URL);
await direct?.end();

if (app !== undefined) {
  const vector = await app.query<{ schema: string; version: string }>(
    `SELECT n.nspname AS schema, e.extversion AS version
       FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'vector'`,
  );
  const v = vector.rows[0];
  check(
    v !== undefined,
    'vector extension installed',
    v === undefined ? 'missing' : `${v.schema} ${v.version}`,
  );
  if (v !== undefined) {
    try {
      const cast = await app.query<{ v: string }>(`SELECT '[1,2,3]'::vector(3)::text AS v`);
      check(cast.rows[0]?.v === '[1,2,3]', 'vector type resolves through the search path');
    } catch (error) {
      check(false, 'vector type resolves through the search path', (error as Error).message);
    }
  }

  const migrations = await app.query<{ applied: number; failed: number; last: string | null }>(
    `SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)::int AS applied,
            count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)::int AS failed,
            max(migration_name) AS last
       FROM _prisma_migrations`,
  );
  const m = migrations.rows[0];
  check(
    m !== undefined && m.applied > 0 && m.failed === 0,
    'migrations applied',
    m === undefined ? '' : `${m.applied} applied, ${m.failed} failed, last ${m.last ?? '-'}`,
  );

  // Global reference data, seeded by migrations (docs/global-tables.md); counts only, no values.
  for (const table of ['platform_settings', 'ai_model_defaults', 'ai_feature_tiers'] as const) {
    const rows = await app.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}"`);
    const n = rows.rows[0]?.n ?? 0;
    check(n > 0, `reference data in ${table}`, `${n} rows`);
  }

  const grants = await app.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM information_schema.role_table_grants
      WHERE table_schema = 'public' AND grantee = ANY($1)`,
    [DATA_API_ROLES],
  );
  const roles = await app.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1)`,
    [DATA_API_ROLES],
  );
  out(`     Data API roles present: ${roles.rows[0]?.n ?? 0} of 3`);
  check(
    grants.rows[0]?.n === 0,
    'Data API roles have no table privileges in public (D10)',
    `${grants.rows[0]?.n ?? '?'} grants`,
  );
  await app.end();
}

out(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;
