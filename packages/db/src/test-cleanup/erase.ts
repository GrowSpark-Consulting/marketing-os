/** Deletes what tests wrote. Only ever on a local server, and only what the caller names. */
import pg from 'pg';
import { BUSINESS_TABLES } from '../business-data/index.js';
import { BUSINESS_A, BUSINESS_B } from '../seed-businesses.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Kept: every suite of packages/db shares these two, and `pnpm db:seed` makes them. */
export const SHARED: readonly string[] = [BUSINESS_A.id, BUSINESS_B.id];
export const RUN_NAME = 'mos-test-run';

/** The test database, or null when there is none (a unit test without Docker) or when it is not local. */
export function localTestUrl(url = process.env.DATABASE_URL): string | null {
  if (url === undefined || url === '') return null;
  return LOCAL_HOSTS.has(new URL(url).hostname) ? url : null;
}

export async function withClient<T>(
  connectionString: string,
  work: (client: pg.Client) => Promise<T>,
  name = 'mos-test-cleanup',
): Promise<T> {
  const client = new pg.Client({ connectionString, application_name: name });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

const childrenFirst = [...BUSINESS_TABLES].reverse();

/**
 * Deletes the rows of these businesses, children first (the names come from checkedTables: plain identifiers). `since`: only the
 * rows made from then on. The activity log lets go of its rows only while the business is being erased (D36).
 */
async function eraseRows(client: pg.Client, ids: readonly string[], since: Date | null) {
  await client.query(
    `UPDATE businesses SET deletion_requested_at = COALESCE(deletion_requested_at, now()),
       deletion_due_at = COALESCE(deletion_due_at, now()), erase_started_at = now()
     WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  const newer = since === null ? '' : ' AND created_at >= $2';
  const values = since === null ? [ids] : [ids, since];
  for (const { table, laterColumns = [] } of childrenFirst) {
    if (laterColumns.length === 0) continue;
    const set = laterColumns.map((column) => `"${column}" = NULL`).join(', ');
    await client.query(
      `UPDATE "${table}" SET ${set} WHERE business_id = ANY($1::uuid[])${newer}`,
      values,
    );
  }
  for (const { table } of childrenFirst) {
    await client.query(
      `DELETE FROM "${table}" WHERE business_id = ANY($1::uuid[])${newer}`,
      values,
    );
  }
}

async function inTransaction(client: pg.Client, work: () => Promise<void>): Promise<void> {
  await client.query('BEGIN');
  try {
    await work();
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

/** Removes these businesses with all their rows, then these users. Tries once more when a late write got in between. */
export async function eraseCreated(
  client: pg.Client,
  { businesses, users }: { businesses: readonly string[]; users: readonly string[] },
): Promise<void> {
  const ids = businesses.filter((id) => !SHARED.includes(id));
  const erase = () =>
    inTransaction(client, async () => {
      if (ids.length > 0) {
        await eraseRows(client, ids, null);
        await client.query('DELETE FROM businesses WHERE id = ANY($1::uuid[])', [ids]);
        await client.query(
          'DELETE FROM business_deletions WHERE deleted_business_id = ANY($1::uuid[])',
          [ids],
        );
      }
      if (users.length === 0) return;
      await client.query('DELETE FROM user_idempotency_keys WHERE user_id = ANY($1::uuid[])', [
        users,
      ]);
      // A user of one of the two shared businesses goes at the end of the run (eraseSharedRows).
      await client.query(
        `DELETE FROM users u WHERE id = ANY($1::uuid[])
           AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id)
           AND NOT EXISTS (SELECT 1 FROM invitations i
                           WHERE i.invited_by_user_id = u.id OR i.accepted_by_user_id = u.id)`,
        [users],
      );
    });
  try {
    await erase();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await erase();
  }
}

/** The rows a run left in the two shared businesses, and the users that were only in them. */
export async function eraseSharedRows(client: pg.Client, since: Date): Promise<void> {
  await inTransaction(client, async () => {
    const { rows } = await client.query<Record<string, unknown>>(
      `SELECT id, deletion_requested_at, deletion_due_at, erase_started_at FROM businesses
       WHERE id = ANY($1::uuid[]) FOR UPDATE`,
      [SHARED],
    );
    if (rows.length === 0) return;
    await eraseRows(client, SHARED, since);
    for (const row of rows) {
      await client.query(
        `UPDATE businesses SET deletion_requested_at = $2, deletion_due_at = $3, erase_started_at = $4
         WHERE id = $1`,
        [row.id, row.deletion_requested_at, row.deletion_due_at, row.erase_started_at],
      );
    }
    await client.query(
      `DELETE FROM users u WHERE created_at >= $1
         AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM invitations i
                         WHERE i.invited_by_user_id = u.id OR i.accepted_by_user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM user_idempotency_keys k WHERE k.user_id = u.id)
         AND provider = 'test'`,
      [since],
    );
  });
}
