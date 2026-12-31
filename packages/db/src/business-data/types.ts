/**
 * What a module says about each of its business-owned tables (D36, D25). One list serves both the deletion of a
 * whole business and the later export, so neither can miss a table: business-data.test.ts compares it with the
 * Prisma schema and with the table in D25.
 */

export interface BusinessTable {
  /** The table's name in PostgreSQL. */
  table: string;
  owner: 'A' | 'B';
  /** Whether the business export (D25, not built yet) takes it; if not, why. */
  export: true | { skip: string };
  /**
   * Columns that point at a table further down the list (two tables that point at each other). The deletion sets
   * them to null first; the import fills them in a second pass.
   */
  laterColumns?: readonly string[];
  /**
   * Only for a table that points at a contact: the section of "export my data" its rows are in (apps/api,
   * contact-files.ts), or why the person does not get them (D37). Such rows must also go with the contact's erase.
   */
  person?: string | { skip: string };
  /** The storage areas its files are in (packages/storage, STORAGE_AREAS). */
  files?: readonly string[];
}

const NAME = /^[a-z][a-z0-9_]{0,62}$/;

/** The names go into SQL as identifiers: only plain ones, each table once. */
export function checkedTables(tables: readonly BusinessTable[]): readonly BusinessTable[] {
  const seen = new Set<string>();
  for (const { table, laterColumns = [] } of tables) {
    for (const name of [table, ...laterColumns]) {
      if (!NAME.test(name)) throw new Error(`Business table list: "${name}" is not a plain name.`);
    }
    if (table === 'businesses') throw new Error('Business table list: leave out businesses.');
    if (seen.has(table)) throw new Error(`Business table list: ${table} is there twice.`);
    seen.add(table);
  }
  return Object.freeze([...tables]);
}
