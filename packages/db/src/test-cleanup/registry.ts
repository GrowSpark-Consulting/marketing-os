/**
 * What a test file wrote that has to go again: the businesses and users it created. Kept on `globalThis`, so that the clean-up
 * of the files (packages/storage/src/test-cleanup) finds it without importing this package.
 *
 * Nobody has to report anything: every INSERT into the two tables is seen on its way to PostgreSQL. A suite cannot forget it,
 * whether it creates a business through the API, the identity store or SQL.
 */
import pg from 'pg';

const KEY = Symbol.for('marketing-os.test-created');

export interface Created {
  businesses: Set<string>;
  users: Set<string>;
}

export function created(): Created {
  const store = globalThis as unknown as Record<symbol, Created | undefined>;
  store[KEY] ??= { businesses: new Set(), users: new Set() };
  return store[KEY];
}

const INSERT = /^\s*INSERT\s+INTO\s+(?:"?public"?\.)?"?(businesses|users)"?\s*\(([^)]*)\)/i;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The table and the IDs an INSERT writes; null: another statement, or its IDs are not among the values. */
export function insertedIds(
  text: string,
  values: readonly unknown[],
): { table: 'businesses' | 'users'; ids: string[] } | null {
  const match = INSERT.exec(text);
  if (match === null) return null;
  const columns = (match[2] ?? '').split(',').map((column) => column.trim().replaceAll('"', ''));
  const at = columns.indexOf('id');
  if (at === -1) return null;
  const ids = values.filter(
    (value, i): value is string =>
      i % columns.length === at && typeof value === 'string' && UUID.test(value),
  );
  return { table: (match[1] ?? '').toLowerCase() as 'businesses' | 'users', ids };
}

/** Starts watching. Once per test file. */
export function watchInserts(): void {
  const prototype = pg.Client.prototype as unknown as {
    query: (this: unknown, ...args: unknown[]) => unknown;
  };
  const original = prototype.query;
  prototype.query = function query(this: unknown, ...args: unknown[]) {
    const [first, second] = args;
    const config = typeof first === 'object' && first !== null ? first : { text: first };
    const { text, values } = config as { text?: unknown; values?: unknown };
    const given = Array.isArray(values) ? values : Array.isArray(second) ? second : [];
    if (typeof text === 'string') {
      const found = insertedIds(text, given);
      for (const id of found?.ids ?? []) created()[found?.table ?? 'users'].add(id.toLowerCase());
    }
    return original.apply(this, args);
  };
}
