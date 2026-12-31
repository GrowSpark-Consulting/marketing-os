/**
 * The list of business tables is complete and in order (D36): the deletion of a business, and later its export (D25),
 * go by it. A new table fails here until its developer lists it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { A_TABLES } from './business-data/a-tables.js';
import { B_TABLES } from './business-data/b-tables.js';
import { BUSINESS_TABLES } from './business-data/index.js';
import { checkedTables } from './business-data/types.js';
import { isBusinessOwned, parseSchema } from './schema-guard.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const schemaDir = `${root}packages/db/prisma/schema/`;
const models = parseSchema(
  readdirSync(schemaDir)
    .filter((file) => file.endsWith('.prisma'))
    .map((file) => ({ file, text: readFileSync(schemaDir + file, 'utf8') })),
);
const owned = models.filter(isBusinessOwned);
const tableOf = new Map(models.map((model) => [model.name, model.table]));
const columnOf = (model: (typeof models)[number], field: string) =>
  /@map\("([^"]+)"\)/.exec(model.fieldLines.get(field) ?? '')?.[1] ?? field;

describe('the list of business tables', () => {
  it('has every business table of the schema, each with the developer who owns its schema file', () => {
    const listed = BUSINESS_TABLES.map(({ table, owner }) => `${owner} ${table}`).sort();
    const inSchema = owned.map((m) => `${m.file.startsWith('a-') ? 'A' : 'B'} ${m.table}`).sort();
    // Missing here? Add the table to business-data/a-tables.ts or b-tables.ts (docs/api/business-deletion.md).
    expect(listed).toEqual(inSchema);
    expect(A_TABLES.every((t) => t.owner === 'A') && B_TABLES.every((t) => t.owner === 'B')).toBe(
      true,
    );
  });

  it('has parents before children; a column that points further down is named in laterColumns', () => {
    const position = new Map(BUSINESS_TABLES.map(({ table }, i) => [table, i]));
    const problems: string[] = [];
    for (const model of owned) {
      const own = BUSINESS_TABLES.find(({ table }) => table === model.table);
      const later = model.relations.flatMap((relation) => {
        const target = position.get(tableOf.get(relation.target) ?? '');
        if (target === undefined || target <= (position.get(model.table) ?? -1)) return [];
        return (relation.fields ?? [])
          .filter((field) => field !== 'businessId')
          .map((field) => columnOf(model, field));
      });
      const declared = [...(own?.laterColumns ?? [])].sort();
      if (JSON.stringify(later.sort()) !== JSON.stringify(declared)) {
        problems.push(`${model.table}: laterColumns must be [${later.join(', ')}]`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('every table that points at a contact says so with a foreign key, and what the person gets of it (Week 10)', () => {
    const about = owned.filter(
      (model) =>
        model.name !== 'Contact' &&
        [...model.fieldLines.keys()].some((field) => /^contact(A|B)?Id$/.test(field)),
    );
    const linked = owned.filter(
      (model) => model.name !== 'Contact' && model.relations.some((r) => r.target === 'Contact'),
    );
    // Without a foreign key an erase could leave rows of a person behind without anybody noticing.
    expect(about.map((m) => m.table).sort()).toEqual(
      linked
        .filter((m) => m.relations.some((r) => r.fields !== undefined && r.target === 'Contact'))
        .map((m) => m.table)
        .sort(),
    );
    // Missing here? Say in `person` which section of "export my data" has the rows (docs/api/business-deletion.md).
    const declared = BUSINESS_TABLES.filter((t) => t.person !== undefined).map((t) => t.table);
    expect(declared.sort()).toEqual(about.map((m) => m.table).sort());
  });

  it('is the table list of D25, the business export', () => {
    const text = readFileSync(`${root}docs/decisions/D25-business-export.md`, 'utf8');
    const exported = [...text.matchAll(/^\|\s*\d+\s*\|\s*`([a-z0-9_]+)`/gm)].map((m) => m[1]);
    const taken = BUSINESS_TABLES.filter((t) => t.export === true).map((t) => t.table);
    expect(exported).toEqual(['businesses', ...taken]);
    const left = BUSINESS_TABLES.filter((t) => t.export !== true).map((t) => t.table);
    expect(left.filter((table) => !text.includes(`| \`${table}\``))).toEqual([]);
  });

  it('refuses a name that is not plain, and a table listed twice', () => {
    const entry = { owner: 'A', export: true } as const;
    expect(() => checkedTables([{ ...entry, table: 'x"; DROP' }])).toThrow('plain name');
    expect(() => checkedTables([{ ...entry, table: 'businesses' }])).toThrow('leave out');
    expect(() =>
      checkedTables([
        { ...entry, table: 'a' },
        { ...entry, table: 'a' },
      ]),
    ).toThrow('twice');
  });
});
