/** What tests create goes again, whatever way they created it. */
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { createDatabase } from '../database.js';
import { eraseCreated, localTestUrl, withClient } from './erase.js';
import { created, insertedIds } from './registry.js';

const url = localTestUrl() ?? '';
const database = createDatabase({ connectionString: url });
afterAll(() => database.close());

it('sees a business and its owner, and removes them with all their rows', async () => {
  const run = randomUUIDv7();
  const owner = await database.identity.syncUser({
    provider: 'test',
    providerUserId: run,
    email: `${run}@example.com`,
    name: 'Owner',
  });
  const { id } = await database.identity.createBusinessWithOwner(owner.id, {
    name: 'Cleaned up',
    slug: `clean-${run}`,
  });
  expect(created().businesses.has(id)).toBe(true);
  expect(created().users.has(owner.id)).toBe(true);
  await withClient(url, async (client) => {
    await eraseCreated(client, { businesses: [id], users: [owner.id] });
    for (const [table, column, value] of [
      ['businesses', 'id', id],
      ['activity_log', 'business_id', id],
      ['memberships', 'business_id', id],
      ['users', 'id', owner.id],
    ] as const) {
      const { rows } = await client.query(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [value]);
      expect(rows, table).toEqual([]);
    }
  });
});

it('reads the IDs out of an INSERT, also of several rows', () => {
  const [a, b] = [randomUUIDv7(), randomUUIDv7()];
  const sql = 'INSERT INTO "public"."businesses" ("name","id") VALUES ($1,$2),($3,$4)';
  expect(insertedIds(sql, ['x', a, 'y', b])).toEqual({ table: 'businesses', ids: [a, b] });
  expect(insertedIds('INSERT INTO "business_settings" ("id") VALUES ($1)', [a])).toBeNull();
  expect(insertedIds('SELECT * FROM users', [])).toBeNull();
});

it('works on a local server only', () => {
  expect(localTestUrl('postgresql://u:p@db.example.com:5432/x')).toBeNull();
});
