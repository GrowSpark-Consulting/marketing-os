/**
 * Vitest `globalSetup` of the same packages: the guard. When a run ends and a business it created is still there, the run
 * fails and says which. The two shared businesses stay; the rows the run added to them go.
 *
 * Two runs at the same time cannot tell their businesses apart, so the first to end only warns.
 */
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { eraseSharedRows, localTestUrl, RUN_NAME, SHARED } from './erase.js';

export default async function setup(
  project: TestProject,
): Promise<(() => Promise<void>) | undefined> {
  // The tests get DATABASE_URL from the config; this process does not.
  const { DATABASE_URL } = project.config.env as { DATABASE_URL?: string };
  const url = localTestUrl(DATABASE_URL ?? process.env.DATABASE_URL);
  if (url === null) return undefined;
  // Open for the whole run: this is how another run sees us.
  const client = new pg.Client({ connectionString: url, application_name: RUN_NAME });
  client.on('error', () => undefined);
  try {
    await client.connect();
  } catch {
    // Unit tests run without Docker; the integration tests say themselves what is missing.
    return undefined;
  }
  const { rows } = await client.query<{ now: Date }>('SELECT now()');
  const since = rows[0]?.now ?? new Date();

  return async () => {
    try {
      const others = await client.query(
        `SELECT 1 FROM pg_stat_activity
         WHERE application_name = $1 AND datname = current_database() AND pid <> pg_backend_pid()`,
        [RUN_NAME],
      );
      const alone = others.rows.length === 0;
      if (alone) await eraseSharedRows(client, since);
      const left = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM businesses WHERE created_at >= $1 AND NOT id = ANY($2::uuid[]) ORDER BY id',
        [since, SHARED],
      );
      if (left.rows.length === 0) return;
      const list = left.rows.slice(0, 20).map(({ id, name }) => `  ${id}  ${name}`);
      const message = `This run left ${String(left.rows.length)} businesses in the database:\n${list.join('\n')}`;
      if (!alone) {
        process.stderr.write(`${message}\n(or another run that is still going made them)\n`);
        return;
      }
      throw new Error(
        `${message}\nTests must delete what they create: packages/db/src/test-cleanup.`,
      );
    } finally {
      await client.end();
    }
  };
}
