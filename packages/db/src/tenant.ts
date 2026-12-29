/**
 * The tenant-scoped client: `forBusiness(prisma, businessId)` (Week 1 plan day 2; CLAUDE.md rule 3).
 *
 * A Prisma client extension that runs on every model operation, also inside `$transaction`:
 *
 * - Reads, updates, deletes, counts, aggregates and groupBy get `business_id = <current business>`
 *   added to their filter (`id = <current business>` for the Business model, the tenant root).
 * - Creates, createMany, createManyAndReturn and upsert get `business_id` set to the current business.
 * - A different business ID anywhere in a filter or in written data throws TenantIsolationError, as
 *   does writing the `business` relation, writing a global table, or `connect` / `connectOrCreate` /
 *   `set` inside a nested write (they could attach another business's rows).
 * - Nested `create` inside a relation gets `business_id` set too, so nested writes stay in the business.
 * - Raw SQL (`$queryRaw`, `$executeRaw` and the Unsafe variants) throws: raw SQL on business tables
 *   lives only inside packages/db and goes through `queryRawForBusiness` (raw.ts).
 * - Business cannot be created, upserted or deleted here: creating a business happens before a
 *   business context exists (day 3), and hard delete is an explicit job (D11).
 * - Append-only models (ActivityLog, rule 18) can be created and read, never updated or deleted,
 *   directly or through a nested write.
 * - Sealed models (Secret: encrypted tokens, D13) are not reachable at all: not directly, not
 *   through a relation in `include` / `select` / `_count`, a relation filter or a nested write.
 *   Only the vault store (vault-store.ts, imported by packages/vault alone) builds a client that
 *   may touch them.
 *
 * Anything the extension does not recognise (a new operation, a new nested-write key, an unknown
 * model) throws instead of passing through: the client fails closed.
 *
 * TenantIsolationError means a bug in our code, not a user error: the API reports it as 500 INTERNAL.
 * A request for another business's row simply finds nothing, which the API turns into 404 (rule 4).
 */
import type { PrismaClient } from './client.js';
import { Prisma } from './generated/prisma/client.js';
import { buildModelRegistry, type ModelInfo, type ModelRegistry } from './datamodel.js';

export class TenantIsolationError extends Error {
  constructor(message: string) {
    super(`Tenant isolation: ${message}`);
    this.name = 'TenantIsolationError';
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validates and normalises (lower-case) a business ID. */
export function normaliseBusinessId(businessId: unknown): string {
  if (typeof businessId !== 'string' || !UUID_PATTERN.test(businessId)) {
    throw new TenantIsolationError('the business ID must be a UUID.');
  }
  return businessId.toLowerCase();
}

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function forEachItem(value: unknown, fn: (item: unknown) => void): void {
  if (Array.isArray(value)) value.forEach(fn);
  else fn(value);
}

function mapItems(value: unknown, fn: (item: unknown) => unknown): unknown {
  return Array.isArray(value) ? value.map(fn) : fn(value);
}

/** Every string inside a value (a plain string, or a filter such as { equals }, { in: [...] }). */
function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, out));
  else if (isPlainObject(value)) Object.values(value).forEach((item) => collectStrings(item, out));
  return out;
}

const LOGICAL_KEYS = new Set(['AND', 'OR', 'NOT']);
const RELATION_FILTER_KEYS = new Set(['some', 'every', 'none', 'is', 'isNot']);
const WHERE_DATA_KEYS = new Set(['where', 'data']);

/** Operations that filter many rows: the business filter is merged into `where`. */
const MANY_FILTER_OPERATIONS = new Set([
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);
const UNIQUE_READ_OPERATIONS = new Set(['findUnique', 'findUniqueOrThrow']);

/** Raw-SQL methods hidden from the tenant client's type (and rejected at runtime). */
type RawMethods =
  '$queryRaw' | '$queryRawUnsafe' | '$executeRaw' | '$executeRawUnsafe' | '$queryRawTyped';
/** Lifecycle methods belong to whoever owns the underlying client, not to request code. */
type LifecycleMethods = '$connect' | '$disconnect' | '$on';
/**
 * Global tables (docs/global-tables.md) are not reachable through the tenant client. Add each new
 * global model's delegate here; the runtime check rejects it regardless.
 */
type GlobalDelegates =
  | 'platformSetting'
  | 'user'
  | 'aiModelDefault'
  | 'aiFeatureTier'
  | 'actionPolicy'
  | 'userIdempotencyKey'
  | 'metaDataDeletion'
  | 'businessDeletion';
/** Sealed models: only packages/vault reaches them, through the vault store (D13). */
type SealedDelegates = 'secret';

/** Models the tenant client refuses everywhere (runtime list; the type above hides the delegate). */
export const SEALED_MODELS: ReadonlySet<string> = new Set(['Secret']);

/**
 * Append-only models (CLAUDE.md rule 18): rows can be created and read, never updated or deleted,
 * not even through a nested write. A database trigger refuses it as well (day 6).
 */
export const APPEND_ONLY_MODELS: ReadonlySet<string> = new Set([
  'ActivityLog',
  // Consent proof and the contact timeline (day 11, D19): the erase store deletes them deliberately.
  'ContactConsent',
  'ContactEvent',
  // Where contacts came from (week 5, D34): removed only with the contact, by the erase store.
  'ContactTouch',
]);

/** Operations and nested-write keys that change or remove existing rows. */
const CHANGING_OPERATIONS = new Set([
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
  'disconnect',
  'set',
]);

function assertNotAppendOnly(info: ModelInfo, operation: string): void {
  if (APPEND_ONLY_MODELS.has(info.name) && CHANGING_OPERATIONS.has(operation)) {
    throw new TenantIsolationError(
      `${info.name} is append-only: "${operation}" is not allowed (CLAUDE.md rule 18).`,
    );
  }
}

class TenantGuard {
  constructor(
    private readonly registry: ModelRegistry,
    private readonly businessId: string,
    private readonly allowSealed: boolean,
  ) {}

  /** Every model the client touches (top level, relations, filters, nested writes) passes here. */
  model(name: string | undefined): ModelInfo {
    const info = name === undefined ? undefined : this.registry.get(name);
    if (info === undefined) throw new TenantIsolationError(`unknown model "${String(name)}".`);
    if (!this.allowSealed && SEALED_MODELS.has(info.name)) {
      throw new TenantIsolationError(
        `${info.name} is sealed: only packages/vault may read or write it (D13).`,
      );
    }
    return info;
  }

  /** A business-ID value (string or filter) may only name the current business. */
  checkTenantValue(info: ModelInfo, value: unknown): void {
    for (const id of collectStrings(value)) {
      if (id.toLowerCase() !== this.businessId) {
        throw new TenantIsolationError(
          `${info.name}: code passed a business ID that is not the current business.`,
        );
      }
    }
  }

  // ---- Filters ---------------------------------------------------------------------------------

  checkWhere(info: ModelInfo, where: unknown): void {
    if (Array.isArray(where)) {
      where.forEach((item) => {
        this.checkWhere(info, item);
      });
      return;
    }
    if (!isPlainObject(where)) return;

    for (const [key, value] of Object.entries(where)) {
      if (LOGICAL_KEYS.has(key)) {
        this.checkWhere(info, value);
        continue;
      }
      const field = info.fields.get(key);
      if (field === undefined) {
        // A compound unique input such as `businessId_key: { businessId, key }`.
        if (info.tenantField !== undefined && isPlainObject(value) && info.tenantField in value) {
          this.checkTenantValue(info, value[info.tenantField]);
        }
        continue;
      }
      if (key === info.tenantField) {
        this.checkTenantValue(info, value);
      } else if (field.kind === 'object') {
        this.checkRelationFilter(this.model(field.type), value);
      }
      // Other scalars (including Json, whose content is data, not filters on business_id) are fine.
    }
  }

  private checkRelationFilter(target: ModelInfo, filter: unknown): void {
    if (!isPlainObject(filter)) return;
    const keys = Object.keys(filter);
    if (keys.some((key) => RELATION_FILTER_KEYS.has(key))) {
      for (const key of keys) this.checkWhere(target, filter[key]);
    } else {
      this.checkWhere(target, filter);
    }
  }

  /** `include` / `select` can carry filters on related rows. */
  checkSelection(info: ModelInfo, selection: unknown): void {
    if (!isPlainObject(selection)) return;
    for (const [key, value] of Object.entries(selection)) {
      if (key === '_count') {
        if (isPlainObject(value)) this.checkSelection(info, value.select);
        continue;
      }
      const field = info.fields.get(key);
      if (field?.kind !== 'object') continue;
      // Checked even for `{ relation: true }`, so a sealed model cannot be included.
      const target = this.model(field.type);
      if (!isPlainObject(value)) continue;
      this.checkWhere(target, value.where);
      this.checkWhere(target, value.cursor);
      this.checkSelection(target, value.select);
      this.checkSelection(target, value.include);
    }
  }

  /** Filter for operations on many rows: the business filter is added to the caller's filter. */
  scopeMany(info: ModelInfo, where: unknown): PlainObject {
    if (where !== undefined && !isPlainObject(where)) {
      throw new TenantIsolationError(`${info.name}: "where" must be an object.`);
    }
    this.checkWhere(info, where);
    return { ...(where ?? {}), [this.tenantFieldOf(info)]: this.businessId };
  }

  /** Filter for single-row operations (findUnique, update, delete, upsert). */
  scopeUnique(info: ModelInfo, where: unknown): PlainObject {
    if (!isPlainObject(where)) {
      throw new TenantIsolationError(`${info.name}: "where" must be an object.`);
    }
    return this.scopeMany(info, where);
  }

  private tenantFieldOf(info: ModelInfo): string {
    if (info.tenantField === undefined) {
      throw new TenantIsolationError(
        `${info.name} is a global table; it is not available through the tenant client.`,
      );
    }
    return info.tenantField;
  }

  // ---- Writes ----------------------------------------------------------------------------------

  /**
   * Data for a new row of a business-owned model. `viaRoot`: the row is created through a relation
   * of Business (e.g. business.update({ data: { settings: { create } } })), so Prisma sets
   * business_id from the parent and the field must not be added.
   */
  createData(info: ModelInfo, data: unknown, viaRoot = false): PlainObject {
    if (info.kind === 'root') {
      throw new TenantIsolationError('a Business cannot be created through the tenant client.');
    }
    if (info.kind === 'global') this.tenantFieldOf(info);
    if (!isPlainObject(data)) {
      throw new TenantIsolationError(`${info.name}: create "data" must be an object.`);
    }

    const out: PlainObject = { ...data };
    const tenantField = this.tenantFieldOf(info);
    if (tenantField in out) this.checkTenantValue(info, out[tenantField]);
    else if (!viaRoot) out[tenantField] = this.businessId;

    return this.writeRelations(info, out);
  }

  updateData(info: ModelInfo, data: unknown): PlainObject {
    if (!isPlainObject(data)) {
      throw new TenantIsolationError(`${info.name}: update "data" must be an object.`);
    }
    const out: PlainObject = { ...data };
    const tenantField = this.tenantFieldOf(info);
    // Moving a row to another business (or changing the business's own ID) is never allowed.
    if (tenantField in out) this.checkTenantValue(info, out[tenantField]);
    return this.writeRelations(info, out);
  }

  private writeRelations(info: ModelInfo, data: PlainObject): PlainObject {
    for (const [key, value] of Object.entries(data)) {
      const field = info.fields.get(key);
      if (field?.kind === 'object') data[key] = this.nestedWrite(info, field.type, key, value);
    }
    return data;
  }

  private nestedWrite(
    parent: ModelInfo,
    targetName: string,
    fieldName: string,
    ops: unknown,
  ): PlainObject {
    const target = this.model(targetName);
    const where = `${parent.name}.${fieldName}`;
    if (target.kind === 'root') {
      throw new TenantIsolationError(
        `${where}: the business relation cannot be written; the tenant client sets businessId itself.`,
      );
    }
    if (target.kind === 'global') {
      throw new TenantIsolationError(
        `${where}: ${target.name} is a global table and cannot be written through the tenant client.`,
      );
    }
    if (!isPlainObject(ops)) {
      throw new TenantIsolationError(`${where}: a nested write must be an object.`);
    }

    const viaRoot = parent.kind === 'root';
    const out: PlainObject = {};
    for (const [op, value] of Object.entries(ops)) {
      assertNotAppendOnly(target, op);
      switch (op) {
        case 'create':
          out[op] = mapItems(value, (item) => this.createData(target, item, viaRoot));
          break;
        case 'createMany': {
          if (!isPlainObject(value)) {
            throw new TenantIsolationError(`${where}: createMany must be an object.`);
          }
          out[op] = {
            ...value,
            data: mapItems(value.data, (item) => this.createData(target, item, viaRoot)),
          };
          break;
        }
        case 'update':
        case 'updateMany':
          out[op] = mapItems(value, (item) => this.nestedUpdate(target, item));
          break;
        case 'upsert':
          out[op] = mapItems(value, (item) => {
            if (!isPlainObject(item)) {
              throw new TenantIsolationError(`${where}: upsert must be an object.`);
            }
            this.checkWhere(target, item.where);
            return {
              ...item,
              create: this.createData(target, item.create, viaRoot),
              update: this.updateData(target, item.update),
            };
          });
          break;
        case 'delete':
        case 'deleteMany':
        case 'disconnect':
          // Scoped to rows already related to the parent, which is in the current business.
          forEachItem(value, (item) => {
            this.checkWhere(target, item);
          });
          out[op] = value;
          break;
        case 'connect':
        case 'connectOrCreate':
        case 'set':
          throw new TenantIsolationError(
            `${where}: "${op}" is not allowed through the tenant client, because it could attach ` +
              "another business's rows. Create the row in this business, or write the foreign-key " +
              'column after loading the target through the tenant client.',
          );
        default:
          throw new TenantIsolationError(`${where}: unknown nested write "${op}".`);
      }
    }
    return out;
  }

  /** Nested update: `{ where, data }` (lists, updateMany) or the data itself (to-one relations). */
  private nestedUpdate(target: ModelInfo, item: unknown): PlainObject {
    if (!isPlainObject(item)) {
      throw new TenantIsolationError(`${target.name}: a nested update must be an object.`);
    }
    const keys = Object.keys(item);
    const isWhereData =
      'data' in item &&
      keys.every((key) => WHERE_DATA_KEYS.has(key)) &&
      !target.fields.has('data') &&
      !target.fields.has('where');
    if (!isWhereData) return this.updateData(target, item);
    this.checkWhere(target, item.where);
    return { ...item, data: this.updateData(target, item.data) };
  }

  // ---- Top-level operations ----------------------------------------------------------------------

  scopeArgs(modelName: string | undefined, operation: string, rawArgs: unknown): PlainObject {
    const info = this.model(modelName);
    if (info.kind === 'global') this.tenantFieldOf(info);
    if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
      throw new TenantIsolationError(`${info.name}.${operation}: arguments must be an object.`);
    }
    const args: PlainObject = { ...(rawArgs ?? {}) };
    const isRoot = info.kind === 'root';
    assertNotAppendOnly(info, operation);

    const checkReadExtras = () => {
      this.checkWhere(info, args.cursor);
      this.checkSelection(info, args.select);
      this.checkSelection(info, args.include);
    };

    if (UNIQUE_READ_OPERATIONS.has(operation)) {
      args.where = this.scopeUnique(info, args.where);
      checkReadExtras();
      return args;
    }
    if (MANY_FILTER_OPERATIONS.has(operation)) {
      args.where = this.scopeMany(info, args.where);
      checkReadExtras();
      return args;
    }

    switch (operation) {
      case 'create':
      case 'createManyAndReturn':
      case 'createMany':
        if (operation === 'create') args.data = this.createData(info, args.data);
        else args.data = mapItems(args.data, (item) => this.createData(info, item));
        this.checkSelection(info, args.select);
        this.checkSelection(info, args.include);
        return args;
      case 'update':
        args.where = this.scopeUnique(info, args.where);
        args.data = this.updateData(info, args.data);
        this.checkSelection(info, args.select);
        this.checkSelection(info, args.include);
        return args;
      case 'updateMany':
      case 'updateManyAndReturn':
        args.where = this.scopeMany(info, args.where);
        args.data = this.updateData(info, args.data);
        this.checkSelection(info, args.select);
        this.checkSelection(info, args.include);
        return args;
      case 'upsert':
        if (isRoot) {
          throw new TenantIsolationError(
            'a Business cannot be upserted through the tenant client.',
          );
        }
        args.where = this.scopeUnique(info, args.where);
        args.create = this.createData(info, args.create);
        args.update = this.updateData(info, args.update);
        this.checkSelection(info, args.select);
        this.checkSelection(info, args.include);
        return args;
      case 'delete':
      case 'deleteMany':
        if (isRoot) {
          throw new TenantIsolationError(
            'a Business cannot be deleted through the tenant client (soft delete with deletedAt; hard delete is an explicit job, D11).',
          );
        }
        args.where =
          operation === 'delete'
            ? this.scopeUnique(info, args.where)
            : this.scopeMany(info, args.where);
        this.checkSelection(info, args.select);
        this.checkSelection(info, args.include);
        return args;
      default:
        throw new TenantIsolationError(
          `${info.name}.${operation} is not supported by the tenant client.`,
        );
    }
  }
}

const registryCache = new WeakMap<object, ModelRegistry>();

/** Reads the model registry from the client's runtime data model (once per client). */
function registryFor(prisma: PrismaClient): ModelRegistry {
  let registry = registryCache.get(prisma);
  if (registry === undefined) {
    const runtimeDataModel = (prisma as unknown as { _runtimeDataModel?: unknown })
      ._runtimeDataModel;
    registry = buildModelRegistry(runtimeDataModel);
    registryCache.set(prisma, registry);
  }
  return registry;
}

/**
 * The one raw statement a tenant client lets through: it holds no data and ends with its transaction. INTERNAL: used by
 * `readWithoutJit` (transactions.ts).
 */
export const JIT_OFF = Prisma.sql`SET LOCAL jit = off`;

function isJitOff(operation: string, args: unknown): boolean {
  if (operation !== '$executeRaw') return false;
  const { sql, values } = args as Partial<Prisma.Sql>;
  return sql === JIT_OFF.sql && values?.length === 0;
}

function extendForBusiness(prisma: PrismaClient, businessId: string, allowSealed: boolean) {
  const guard = new TenantGuard(registryFor(prisma), businessId, allowSealed);
  return prisma.$extends({
    name: 'tenant-scope',
    query: {
      // Top-level $allOperations also receives raw-SQL operations (model is undefined).
      $allOperations({ model, operation, args, query }) {
        if (model === undefined) {
          if (isJitOff(operation, args)) return query(args);
          throw new TenantIsolationError(
            `${operation} is not available on the tenant client. Raw SQL on business tables lives in packages/db (queryRawForBusiness).`,
          );
        }
        return query(guard.scopeArgs(model, operation, args));
      },
    },
  });
}

type ExtendedTenantClient = ReturnType<typeof extendForBusiness>;

/** The tenant-scoped client: business-owned models and the current Business only. */
export type TenantClient = Omit<
  ExtendedTenantClient,
  RawMethods | LifecycleMethods | GlobalDelegates | SealedDelegates
>;

/** INTERNAL to packages/db (vault-store.ts): the tenant client plus the sealed Secret model. */
export type SealedTenantClient = Omit<
  ExtendedTenantClient,
  RawMethods | LifecycleMethods | GlobalDelegates
>;

/**
 * Returns a client that can only see and change the given business's data. INTERNAL: request and
 * job code gets it from the context (`ctx.db`), which calls `Database.forBusiness`.
 */
export function forBusiness(prisma: PrismaClient, businessId: string): TenantClient {
  return extendForBusiness(prisma, normaliseBusinessId(businessId), false);
}

/**
 * The same tenant scoping, with sealed models allowed. INTERNAL: used only by vault-store.ts, so the
 * encrypted columns stay behind packages/vault (D13).
 */
export function forBusinessSealed(prisma: PrismaClient, businessId: string): SealedTenantClient {
  return extendForBusiness(prisma, normaliseBusinessId(businessId), true);
}
