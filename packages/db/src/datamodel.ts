/**
 * What the tenant client needs to know about each model: is it the tenant root, business-owned or
 * global; which fields are relations (and to which model) or JSON.
 *
 * Read from the generated client's runtime data model. That property is internal to Prisma (but
 * typed in its runtime declarations), so this module fails closed: if it is missing or has an
 * unexpected shape, building the registry throws and nothing can query. A test pins the shape, so
 * a Prisma upgrade that changes it fails CI instead of weakening tenant isolation.
 */

/** The tenant root model: its own `id` is the business ID (docs/global-tables.md). */
export const TENANT_ROOT_MODEL = 'Business';
/** The column every business-owned model has (CLAUDE.md rule 2). */
export const TENANT_FIELD = 'businessId';

export type ModelKind = 'root' | 'business' | 'global';

export interface FieldInfo {
  readonly name: string;
  readonly kind: 'scalar' | 'enum' | 'object' | 'unsupported';
  /** Scalar type (String, Json, …) or, for relations, the target model. */
  readonly type: string;
}

export interface ModelInfo {
  readonly name: string;
  readonly kind: ModelKind;
  /** The field that holds the business ID: `id` for the root, `businessId` for business-owned models. */
  readonly tenantField: string | undefined;
  readonly fields: ReadonlyMap<string, FieldInfo>;
}

export type ModelRegistry = ReadonlyMap<string, ModelInfo>;

interface RuntimeField {
  name: unknown;
  kind: unknown;
  type: unknown;
}

function fail(reason: string): never {
  throw new Error(
    `Prisma runtime data model has an unexpected shape (${reason}). The tenant client refuses to ` +
      'start; check packages/db/src/datamodel.ts after a Prisma upgrade.',
  );
}

const FIELD_KINDS = new Set(['scalar', 'enum', 'object', 'unsupported']);

export function buildModelRegistry(runtimeDataModel: unknown): ModelRegistry {
  if (typeof runtimeDataModel !== 'object' || runtimeDataModel === null) fail('not an object');
  const models = (runtimeDataModel as { models?: unknown }).models;
  if (typeof models !== 'object' || models === null) fail('no models');

  const registry = new Map<string, ModelInfo>();
  for (const [name, model] of Object.entries(models)) {
    const rawFields = (model as { fields?: unknown }).fields;
    if (!Array.isArray(rawFields)) fail(`model ${name} has no fields array`);

    const fields = new Map<string, FieldInfo>();
    for (const raw of rawFields as RuntimeField[]) {
      if (
        typeof raw.name !== 'string' ||
        typeof raw.type !== 'string' ||
        typeof raw.kind !== 'string' ||
        !FIELD_KINDS.has(raw.kind)
      ) {
        fail(`model ${name} has a field without name, kind or type`);
      }
      fields.set(raw.name, {
        name: raw.name,
        kind: raw.kind as FieldInfo['kind'],
        type: raw.type,
      });
    }

    const tenantField = fields.get(TENANT_FIELD);
    let kind: ModelKind;
    if (name === TENANT_ROOT_MODEL) kind = 'root';
    else if (tenantField !== undefined && tenantField.kind === 'scalar') kind = 'business';
    else kind = 'global';

    registry.set(name, {
      name,
      kind,
      tenantField: kind === 'root' ? 'id' : kind === 'business' ? TENANT_FIELD : undefined,
      fields,
    });
  }

  if (registry.get(TENANT_ROOT_MODEL)?.kind !== 'root') fail(`no ${TENANT_ROOT_MODEL} model`);
  return registry;
}
