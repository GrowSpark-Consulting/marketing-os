/**
 * Schema-guard helpers (CLAUDE.md rule 2, D11, D12): a small parser for our Prisma schema files and
 * the composite-foreign-key check. Used by guards.test.ts on the real schema and on the fixtures in
 * schema-guard-fixtures/. Test-only: not exported from the package and not built into dist.
 */

/** The tenant root model: its own `id` is the business ID (docs/global-tables.md). */
export const TENANT_ROOT = 'Business';

export interface ParsedRelation {
  /** The relation field, e.g. `campaign`. */
  field: string;
  /** The target model, without `?` or `[]`. */
  target: string;
  /** `fields: [...]`, `references: [...]`, `onDelete: X`; undefined when not stated. */
  fields: string[] | undefined;
  references: string[] | undefined;
  onDelete: string | undefined;
  line: string;
}

export interface ParsedModel {
  name: string;
  file: string;
  table: string;
  fieldLines: Map<string, string>;
  blockAttributes: string[];
  /** Relation fields that hold the foreign key (`@relation(fields: …)`), the owning side. */
  relations: ParsedRelation[];
}

export interface SchemaFile {
  file: string;
  text: string;
}

function list(source: string, key: string): string[] | undefined {
  const match = new RegExp(String.raw`\b${key}:\s*\[([^\]]*)\]`).exec(source);
  if (match === null) return undefined;
  return (match[1] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export function parseSchema(files: readonly SchemaFile[]): ParsedModel[] {
  const models: ParsedModel[] = [];
  for (const { file, text: raw } of files) {
    const text = raw
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, '').trim())
      .join('\n');
    for (const match of text.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
      const name = match[1] ?? '';
      const body = match[2] ?? '';
      const lines = body
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '');
      const fieldLines = new Map<string, string>();
      const blockAttributes: string[] = [];
      const relations: ParsedRelation[] = [];
      for (const line of lines) {
        if (line.startsWith('@@')) {
          blockAttributes.push(line);
          continue;
        }
        const [field = '', type = ''] = line.split(/\s+/);
        fieldLines.set(field, line);
        const relation = /@relation\(([^)]*)\)/.exec(line)?.[1];
        if (relation === undefined) continue;
        const fields = list(relation, 'fields');
        if (fields === undefined) continue; // the back-reference side holds no foreign key
        relations.push({
          field,
          target: type.replace(/[?[\]]/g, ''),
          fields,
          references: list(relation, 'references'),
          onDelete: /\bonDelete:\s*(\w+)/.exec(relation)?.[1],
          line,
        });
      }
      const mapAttr = blockAttributes.find((a) => a.startsWith('@@map('));
      const table = /@@map\("([^"]+)"\)/.exec(mapAttr ?? '')?.[1] ?? name;
      models.push({ name, file, table, fieldLines, blockAttributes, relations });
    }
  }
  return models;
}

export function isBusinessOwned(model: ParsedModel): boolean {
  return model.fieldLines.has('businessId');
}

/** True when the model declares `@@unique([businessId, id])` (optionally named). */
export function hasBusinessIdUnique(model: ParsedModel): boolean {
  return model.blockAttributes.some((a) => {
    const columns = /^@@unique\(\s*(?:fields:\s*)?\[([^\]]*)\]/.exec(a)?.[1];
    return columns?.replace(/\s+/g, '') === 'businessId,id';
  });
}

const sameList = (a: readonly string[] | undefined, b: readonly string[]) =>
  a !== undefined && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * D12: a business-owned model that references another business-owned model uses a composite
 * foreign key `(business_id, parent_id)` to the parent's composite unique `(business_id, id)`, so a
 * row can never point at another business's row. SetNull / SetDefault are refused on these keys:
 * PostgreSQL would also null (or reset) business_id. Returns one message per violation.
 */
export function compositeForeignKeyViolations(models: readonly ParsedModel[]): string[] {
  const byName = new Map(models.map((m) => [m.name, m]));
  const violations: string[] = [];
  for (const model of models.filter(isBusinessOwned)) {
    for (const relation of model.relations) {
      const parent = byName.get(relation.target);
      if (parent === undefined || parent.name === TENANT_ROOT || !isBusinessOwned(parent)) continue;
      const where = `${model.name}.${relation.field} -> ${parent.name}`;
      const fkColumn = relation.fields?.[1];
      if (
        relation.fields?.length !== 2 ||
        relation.fields[0] !== 'businessId' ||
        fkColumn === 'businessId'
      ) {
        violations.push(
          `${where}: fields must be [businessId, <parentId>], got [${relation.fields?.join(', ') ?? ''}] (D12)`,
        );
      }
      if (!sameList(relation.references, ['businessId', 'id'])) {
        violations.push(
          `${where}: references must be [businessId, id], got [${relation.references?.join(', ') ?? ''}] (D12)`,
        );
      }
      if (relation.onDelete === undefined) {
        violations.push(`${where}: state onDelete explicitly (D11)`);
      } else if (relation.onDelete === 'SetNull' || relation.onDelete === 'SetDefault') {
        violations.push(
          `${where}: onDelete ${relation.onDelete} would also change business_id; use Restrict or Cascade (D12)`,
        );
      }
      if (!hasBusinessIdUnique(parent)) {
        violations.push(`${where}: ${parent.name} needs @@unique([businessId, id]) (D12)`);
      }
    }
  }
  return violations;
}
