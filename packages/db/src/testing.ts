/**
 * For tests only: `@marketing-os/db/testing`. A throwaway database for a test that writes a lot (50,000 contacts and
 * more), so that it leaves nothing in the shared local database, where most rows cannot be deleted (append-only
 * tables). ESLint and guards.test.ts name the files that may import it.
 *
 *   const temporary = await createTemporaryDatabase(process.env.DATABASE_URL, 'perf');
 *   const database = createDatabase({ connectionString: temporary.connectionString });
 *   afterAll(async () => { await database.close(); await temporary.drop(); }, 60_000);
 *
 * A run that was stopped halfway cannot drop its database: the next run drops those older than two hours.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const PREFIX = 'mos_tmp_';
const STALE_MS = 2 * 60 * 60 * 1000;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const migrations = fileURLToPath(new URL('../prisma/migrations', import.meta.url));

export interface TemporaryDatabase {
  connectionString: string;
  /** Refreshes the planner's statistics, as autovacuum does within about a minute of a large import. */
  analyze(): Promise<void>;
  drop(): Promise<void>;
}

async function withClient<T>(connectionString: string, work: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Ours, by its name `mos_tmp_<made at, ms>_<label>_<random>`, and too old to be in use. */
export function isStaleTemporaryDatabase(name: string, now: number): boolean {
  const madeAt = /^mos_tmp_(\d{13})_[a-z]+_[0-9a-f]{8}$/.exec(name)?.[1];
  return madeAt !== undefined && now - Number(madeAt) > STALE_MS;
}

/** A new database on the same local server, with every migration applied. */
export async function createTemporaryDatabase(
  connectionString: string | undefined,
  label: string,
): Promise<TemporaryDatabase> {
  if (connectionString === undefined || connectionString === '') {
    throw new Error('DATABASE_URL is not set. Start Docker (pnpm infra:up) and create .env.');
  }
  const url = new URL(connectionString);
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error('A temporary database is only made on a local server.');
  }
  if (!/^[a-z]{1,20}$/.test(label)) throw new Error('label: 1 to 20 small letters.');
  const name = `${PREFIX}${String(Date.now())}_${label}_${randomBytes(4).toString('hex')}`;

  // The names are ours and checked above: identifiers cannot be parameters.
  const drop = (database: string) =>
    withClient(connectionString, async (admin) => {
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    });

  await withClient(connectionString, async (admin) => {
    const { rows } = await admin.query<{ datname: string }>('SELECT datname FROM pg_database');
    for (const { datname } of rows) {
      if (isStaleTemporaryDatabase(datname, Date.now())) await drop(datname);
    }
    await admin.query(`CREATE DATABASE "${name}"`);
    // Nothing in it is worth waiting for the disk: a large test then does not hold up the others.
    await admin.query(`ALTER DATABASE "${name}" SET synchronous_commit = off`);
  });
  url.pathname = `/${name}`;
  const own = url.toString();
  try {
    await withClient(own, async (client) => {
      const folders = readdirSync(migrations).filter((folder) => /^\d{14}_/.test(folder));
      for (const folder of folders.sort()) {
        await client.query(readFileSync(`${migrations}/${folder}/migration.sql`, 'utf8'));
      }
    });
  } catch (error) {
    await drop(name);
    throw error;
  }
  return {
    connectionString: own,
    analyze: () =>
      withClient(own, async (client) => {
        await client.query('ANALYZE');
      }),
    drop: () => drop(name),
  };
}
