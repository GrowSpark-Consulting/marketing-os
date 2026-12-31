import { A_TABLES } from './a-tables.js';
import { B_TABLES } from './b-tables.js';
import { checkedTables } from './types.js';

export type { BusinessTable } from './types.js';

/** The sections of "export my data", by the tables about a contact that must be in it. */
export const personSections = (): { table: string; section: string }[] =>
  BUSINESS_TABLES.flatMap(({ table, person }) =>
    typeof person === 'string' ? [{ table, section: person }] : [],
  );

/** Every business-owned table, parents first: the order of the export. The deletion goes the other way. */
export const BUSINESS_TABLES = checkedTables([...A_TABLES, ...B_TABLES]);
