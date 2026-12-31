/**
 * Removing a business (D36), against a throwaway database with rows in every business table. The rows are made from
 * PostgreSQL's own catalogue, so a table added later is filled, and must be emptied, without anyone touching this test.
 */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUSINESS_TABLES } from './business-data/index.js';
import { createBusinessErasureStore, type BusinessErasureStore } from './business-erasure.js';
import { createDatabase, type Database } from './database.js';
import { createMaintenanceStore } from './maintenance.js';
import { createTemporaryDatabase, type TemporaryDatabase } from './testing.js';

const ROWS = 3;
const now = new Date('2026-12-29T10:00:00.000Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

let temporary: TemporaryDatabase;
let database: Database;
let store: BusinessErasureStore;
let sql: Client;

interface Column {
  name: string;
  type: string;
  length: number;
  required: boolean;
}

/** Fills every business table of `businessId` with `ROWS` rows, parents first, each foreign key to a real row. */
async function fill(businessId: string, userId: string) {
  const ids = new Map<string, string[]>();
  const later: string[] = [];
  for (const { table, laterColumns = [] } of BUSINESS_TABLES) {
    const { rows: columns } = await sql.query<Column>(
      `SELECT a.attname AS name, format_type(a.atttypid, NULL) AS type, a.atttypmod AS length,
              a.attnotnull AND NOT a.atthasdef AS required
         FROM pg_attribute a
        WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''`,
      [table],
    );
    const { rows: keys } = await sql.query<{ column: string; parent: string }>(
      `SELECT a.attname AS column, c.confrelid::regclass::text AS parent
         FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f' AND c.conrelid = $1::regclass AND a.attname <> 'business_id'`,
      [table],
    );
    const parentOf = new Map(keys.map((key) => [key.column, key.parent]));
    const made: string[] = [];
    for (let i = 0; i < ROWS; i += 1) {
      const id = randomUUID();
      const values = new Map<string, unknown>([
        ['id', id],
        ['business_id', businessId],
      ]);
      for (const column of columns) {
        if (values.has(column.name)) continue;
        const parent = parentOf.get(column.name);
        if (laterColumns.includes(column.name)) {
          later.push(
            `UPDATE "${table}" SET "${column.name}" = (SELECT id FROM "${parent ?? ''}" WHERE business_id = '${businessId}' LIMIT 1) WHERE id = '${id}'`,
          );
        } else if (parent === 'users') values.set(column.name, userId);
        else if (parent !== undefined) values.set(column.name, ids.get(parent)?.[i]);
        else if (column.required) values.set(column.name, await valueFor(column));
      }
      const names = [...values.keys()];
      try {
        await sql.query(
          `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map((_, n) => `$${String(n + 1)}`).join(', ')})`,
          [...values.values()],
        );
        made.push(id);
      } catch (error) {
        // One row per business (its Brain, its onboarding), or per member.
        if ((error as { code?: string }).code !== '23505' || i === 0) throw error;
        made.push(made[0] ?? '');
      }
    }
    ids.set(table, made);
  }
  for (const statement of later) await sql.query(statement);
}

async function valueFor({ type, length }: Column): Promise<unknown> {
  if (type === 'uuid') return randomUUID();
  if (type === 'jsonb') return '{}';
  if (type === 'boolean') return false;
  if (type === 'bytea') return Buffer.from('x');
  if (type.startsWith('timestamp') || type === 'date') return now;
  if (/^(integer|bigint|smallint|numeric|double precision|real)$/.test(type)) return 1;
  if (type.endsWith('[]')) return [];
  if (type.includes('vector')) return `[${Array.from({ length }, () => 0).join(',')}]`;
  if (type === 'text' || type.startsWith('character')) {
    return randomUUID()
      .replaceAll('-', '')
      .slice(0, length > 4 ? length - 4 : 32);
  }
  const { rows } = await sql.query<{ label: string }>(
    'SELECT enumlabel AS label FROM pg_enum WHERE enumtypid = $1::regtype ORDER BY enumsortorder LIMIT 1',
    [type],
  );
  if (rows[0] === undefined) throw new Error(`No test value for the type ${type}.`);
  return rows[0].label;
}

async function rowsPerTable(businessId: string) {
  const counts: Record<string, number> = {};
  for (const { table } of BUSINESS_TABLES) {
    const { rows } = await sql.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "${table}" WHERE business_id = $1`,
      [businessId],
    );
    counts[table] = rows[0]?.n ?? 0;
  }
  return counts;
}

async function newBusiness(label: string) {
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: label,
    email: `${label}@example.com`,
    name: label,
  });
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO businesses (id, name, slug) VALUES ($1, $2, $2) RETURNING id`,
    [randomUUID(), label],
  );
  const id = rows[0]?.id ?? '';
  await fill(id, user.id);
  return { id, userId: user.id };
}

const schedule = (id: string, userId: string, due: Date) =>
  sql.query(
    `UPDATE businesses SET deletion_requested_at = $2, deletion_due_at = $3, deletion_requested_by_user_id = $4 WHERE id = $1`,
    [id, daysAgo(7), due, userId],
  );

beforeAll(async () => {
  temporary = await createTemporaryDatabase(process.env.DATABASE_URL, 'erasure');
  database = createDatabase({ connectionString: temporary.connectionString });
  store = createBusinessErasureStore(database);
  sql = new Client({ connectionString: temporary.connectionString });
  await sql.connect();
  // The rows are only there to be deleted: they need real keys, not sensible contents.
  const { rows } = await sql.query<{ statement: string }>(
    `SELECT format('ALTER TABLE %s DROP CONSTRAINT %I', conrelid::regclass, conname) AS statement
       FROM pg_constraint WHERE contype = 'c' AND conrelid <> 0 AND connamespace = 'public'::regnamespace
        AND conrelid <> 'businesses'::regclass`,
  );
  for (const { statement } of rows) await sql.query(statement);
}, 180_000);

afterAll(async () => {
  await sql.end();
  await database.close();
  await temporary.drop();
}, 180_000);

describe('removing a business', () => {
  it('empties every business table of it, and touches nothing of another business', async () => {
    const gone = await newBusiness('gone');
    const other = await newBusiness('other');
    const before = await rowsPerTable(gone.id);
    expect(Object.entries(before).filter(([, n]) => n === 0)).toEqual([]);
    const otherBefore = await rowsPerTable(other.id);

    // Not asked for, then not due yet: nothing may go.
    expect(await store.claim(gone.id, now)).toBe(false);
    await expect(store.eraseRows(gone.id)).rejects.toThrow('not being erased');
    await schedule(gone.id, gone.userId, new Date(now.getTime() + 1000));
    expect(await store.claim(gone.id, now)).toBe(false);
    expect(await store.finish(gone.id, now)).toBe(false);
    expect(await rowsPerTable(gone.id)).toEqual(before);

    await schedule(gone.id, gone.userId, now);
    expect(await store.claim(gone.id, now)).toBe(true);
    const counts = await store.eraseRows(gone.id, { batchSize: 2 });
    expect(counts.contacts).toBe(ROWS);
    // A retry after a crash, and a row that a webhook added meanwhile.
    expect(await store.claim(gone.id, now)).toBe(true);
    expect(await store.eraseRows(gone.id)).toEqual({});
    await sql.query(
      `INSERT INTO activity_log (id, business_id, actor_type, action, request_id, correlation_id) VALUES ($1, $2, 'system', 'x.y', 'r', 'c')`,
      [randomUUID(), gone.id],
    );
    expect(await store.finish(gone.id, now)).toBe(true);
    expect(await store.finish(gone.id, now)).toBe(false);

    expect(Object.values(await rowsPerTable(gone.id)).every((n) => n === 0)).toBe(true);
    expect((await sql.query('SELECT 1 FROM businesses WHERE id = $1', [gone.id])).rowCount).toBe(0);
    expect(await rowsPerTable(other.id)).toEqual(otherBefore);
    const { rows } = await sql.query(
      'SELECT deleted_business_id, requested_by_user_id, requested_at, deleted_at FROM business_deletions',
    );
    expect(rows).toEqual([
      {
        deleted_business_id: gone.id,
        requested_by_user_id: gone.userId,
        requested_at: daysAgo(7),
        deleted_at: now,
      },
    ]);
  }, 180_000);

  it('leaves nothing of it anywhere else in the database (Week 10)', async () => {
    const business = await newBusiness(`Leftover${randomUUID().slice(0, 8)}`);
    const { rows: named } = await sql.query<{ name: string }>(
      'SELECT name FROM businesses WHERE id = $1',
      [business.id],
    );
    const name = named[0]?.name ?? '';
    await schedule(business.id, business.userId, now);
    expect(await store.claim(business.id, now)).toBe(true);
    await store.eraseRows(business.id);
    expect(await store.finish(business.id, now)).toBe(true);
    // Every table there is, platform tables included, as text: only the record of the deletion knows the ID.
    const { rows: tables } = await sql.query<{ table: string }>(
      `SELECT tablename AS "table" FROM pg_tables WHERE schemaname = 'public'`,
    );
    expect(tables.length).toBeGreaterThan(BUSINESS_TABLES.length);
    const found: string[] = [];
    for (const { table } of tables) {
      const { rows } = await sql.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "${table}" t
          WHERE t::text LIKE '%' || $1 || '%' OR ($3 AND t::text LIKE '%' || $2 || '%')`,
        // The Owner's own account is called the same in this test, and stays: it is a person's, not the business's.
        [business.id, name, table !== 'users'],
      );
      if ((rows[0]?.n ?? 0) > 0) found.push(table);
    }
    expect(found).toEqual(['business_deletions']);
    const { rows: record } = await sql.query<Record<string, unknown>>(
      'SELECT * FROM business_deletions WHERE deleted_business_id = $1',
      [business.id],
    );
    // IDs and times: nothing that names the business or a person.
    expect(Object.keys(record[0] ?? {}).sort()).toEqual([
      'created_at',
      'deleted_at',
      'deleted_business_id',
      'id',
      'requested_at',
      'requested_by_user_id',
      'updated_at',
    ]);
  }, 180_000);

  it('keeps the activity log append-only for everybody else', async () => {
    const { rows } = await sql.query<{ business_id: string }>(
      'SELECT business_id FROM activity_log LIMIT 1',
    );
    const id = rows[0]?.business_id;
    await expect(
      sql.query('DELETE FROM activity_log WHERE business_id = $1', [id]),
    ).rejects.toThrow('append-only');
    await sql.query(
      'UPDATE businesses SET deletion_requested_at = now(), deletion_due_at = now(), erase_started_at = now() WHERE id = $1',
      [id],
    );
    await expect(
      sql.query(`UPDATE activity_log SET action = 'a.b' WHERE business_id = $1`, [id]),
    ).rejects.toThrow('append-only');
  });

  it('lists only the businesses whose deletion stands still', async () => {
    const make = async (requested: Date | null, due: Date | null, stopped: Date | null) => {
      const id = randomUUID();
      await sql.query(
        `INSERT INTO businesses (id, name, slug, deletion_requested_at, deletion_due_at, deletion_stopped_at) VALUES ($1, 'x', $1::uuid::text, $2, $3, $4)`,
        [id, requested, due, stopped],
      );
      return id;
    };
    const soon = new Date(now.getTime() + 86_400_000);
    await make(null, null, null);
    await make(daysAgo(1), soon, daysAgo(1));
    const stop = await make(daysAgo(1), soon, null);
    const erase = await make(daysAgo(8), daysAgo(1), daysAgo(8));
    const limits = { requestedBefore: daysAgo(0.1), dueBefore: daysAgo(0.1) };
    const listed = await store.listOverdue(limits);
    expect(listed.stop).toEqual([stop]);
    expect(listed.erase).toContain(erase);
  });
});

describe('erasing one person (Week 10)', () => {
  /** Every row that belongs to a contact: through each foreign key to it, and to those rows, whatever the table. */
  async function rowsOf(contactId: string) {
    const { rows: links } = await sql.query<{ child: string; column: string; parent: string }>(
      `SELECT c.conrelid::regclass::text AS child, a.attname AS column, c.confrelid::regclass::text AS parent
         FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f' AND a.attname <> 'business_id'`,
    );
    const found = new Map<string, Set<string>>([['contacts', new Set([contactId])]]);
    for (let grew = true; grew;) {
      grew = false;
      for (const { child, column, parent } of links) {
        const parents = found.get(parent);
        // The contact points back at its touches: that is not a row of another person.
        if (parents === undefined || child === 'contacts') continue;
        const { rows } = await sql.query<{ id: string }>(
          `SELECT id FROM "${child}" WHERE "${column}" = ANY ($1::uuid[])`,
          [[...parents]],
        );
        const ids = found.get(child) ?? new Set<string>();
        const before = ids.size;
        for (const { id } of rows) ids.add(id);
        found.set(child, ids);
        if (ids.size > before) grew = true;
      }
    }
    return found;
  }

  it('removes every row about the contact in every table, and nobody else’s', async () => {
    const business = await newBusiness('person');
    // The rows above point every contact at one touch; in the app a contact points at its own.
    await sql.query(
      `UPDATE contacts c SET first_touch_id = t.id, last_touch_id = t.id, customer_first_touch_id = t.id,
              customer_last_touch_id = t.id
         FROM contact_touches t WHERE t.contact_id = c.id AND c.business_id = $1`,
      [business.id],
    );
    const { rows: people } = await sql.query<{ id: string }>(
      'SELECT id FROM contacts WHERE business_id = $1 ORDER BY id',
      [business.id],
    );
    const [person, neighbour] = [people[0]?.id ?? '', people[1]?.id ?? ''];
    await sql.query(
      'UPDATE contacts SET erase_requested_at = now(), deleted_at = now() WHERE id = $1',
      [person],
    );
    const mine = await rowsOf(person);
    const theirs = await rowsOf(neighbour);
    // Each table about a person has rows of this one: one added later as well.
    const about = BUSINESS_TABLES.filter((t) => t.person !== undefined).map((t) => t.table);
    expect(about.filter((table) => (mine.get(table)?.size ?? 0) === 0)).toEqual([]);

    expect(await createMaintenanceStore(database).eraseContact(business.id, person)).not.toBeNull();

    const left: string[] = [];
    for (const [table, ids] of mine) {
      const { rows } = await sql.query(`SELECT id FROM "${table}" WHERE id = ANY ($1::uuid[])`, [
        [...ids],
      ]);
      if (rows.length > 0) left.push(table);
    }
    expect(left).toEqual([]);
    expect(await rowsOf(neighbour)).toEqual(theirs);
  }, 180_000);
});
