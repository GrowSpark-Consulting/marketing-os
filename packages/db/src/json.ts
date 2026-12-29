/**
 * For filters on a JSON column outside this package, where Prisma is not importable (CLAUDE.md rule 3).
 * `{ customFields: { path: [id], equals: JSON_VALUE_MISSING } }` finds the rows without a value at that path.
 */
import { Prisma } from './generated/prisma/client.js';

export const JSON_VALUE_MISSING = Prisma.DbNull;
