import { A_TABLES } from './a-tables.js';
import { B_TABLES } from './b-tables.js';
import { checkedTables } from './types.js';

export type { BusinessTable } from './types.js';

/** Every business-owned table, parents first: the order of the export. The deletion goes the other way. */
export const BUSINESS_TABLES = checkedTables([...A_TABLES, ...B_TABLES]);
