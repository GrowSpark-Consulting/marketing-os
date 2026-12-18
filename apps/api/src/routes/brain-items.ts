/**
 * Brain services, offers and audiences (Week 2 plan day 8; contracts shared/brain.ts; D17).
 * For each {kind} (services | offers | audiences):
 *   GET    …/brain/{kind}                     (any member)        list, oldest first, cursor on id
 *   POST   …/brain/{kind}                     (drafts.write)      201, Idempotency-Key
 *   PATCH  …/brain/{kind}/{itemId}            (drafts.write)      a hand edit makes a draft accepted
 *   DELETE …/brain/{kind}/{itemId}            (drafts.write)      204, soft delete (rule 19)
 *   POST   …/brain/{kind}/{itemId}/restore    (drafts.write)      within 30 days
 * ({itemId} is the path param :serviceId, :offerId or :audienceId.)
 *
 * Items made by hand are accepted, `source: person`. Limits (ITEM_LIMITS) count items not deleted,
 * drafts included: 409 `limit_reached`. A deleted item is 404 except for restore; restore after
 * 30 days is 409 `restore_window_passed`. Every change writes the activity log; a change to accepted
 * content queues `brain.changed` (search memory) in the same transaction.
 */
import {
  brainAudienceListSchema,
  brainAudienceSchema,
  brainOfferListSchema,
  brainOfferSchema,
  brainServiceListSchema,
  brainServiceSchema,
  createBrainAudienceRequestSchema,
  createBrainOfferRequestSchema,
  createBrainServiceRequestSchema,
  ITEM_LIMITS,
  listBrainItemsQuerySchema,
  updateBrainAudienceRequestSchema,
  updateBrainOfferRequestSchema,
  updateBrainServiceRequestSchema,
  type BrainItemKind,
} from '@marketing-os/contracts';
import {
  ConflictError,
  getContext,
  NotFoundError,
  recordActivity,
  ValidationError,
} from '@marketing-os/core';
import {
  runSerializable,
  type BrainAudience,
  type BrainOffer,
  type BrainService,
  type TenantTransaction,
} from '@marketing-os/db';
import type { Request, RequestHandler } from 'express';
import type { z } from 'zod';
import { definedOnly, parseInput, sendJson, sendNoContent } from '../http.js';
import {
  currentActor,
  itemNames,
  RESTORE_WINDOW_MS,
  toAudienceResponse,
  toDbDate,
  toOfferResponse,
  toServiceResponse,
  type BrainDb,
} from '../services/brain.js';
import { queueBrainChanged } from './brain.js';
import type { RouteDependencies } from './deps.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ItemRow = BrainService | BrainOffer | BrainAudience;
type ListWhere = { deletedAt: null; status?: 'accepted' | 'draft'; id?: { gt: string } };
type Actor = ReturnType<typeof currentActor>;
type ItemSource = 'person' | 'ai';

/** What differs per kind: the table, the input schemas and the response shape. */
interface ItemKind<Row extends ItemRow, Create extends z.ZodType, Update extends z.ZodType> {
  kind: BrainItemKind;
  itemSchema: z.ZodType;
  listSchema: z.ZodType;
  createSchema: Create;
  updateSchema: Update;
  count(db: BrainDb): Promise<number>;
  find(db: BrainDb, id: string): Promise<Row | null>;
  list(db: BrainDb, where: ListWhere, take: number): Promise<Row[]>;
  /** A new accepted item: made by hand (`person`) or confirmed from a scan or brochure (`ai`). */
  create(
    tx: TenantTransaction,
    input: z.output<Create>,
    actor: Actor,
    source: ItemSource,
  ): Promise<Row>;
  /** A hand edit: the changed fields, accepted, `source: person`. */
  update(tx: TenantTransaction, row: Row, input: z.output<Update>, actor: Actor): Promise<Row>;
  setDeleted(tx: TenantTransaction, id: string, deletedAt: Date | null, actor: Actor): Promise<Row>;
  toResponse(row: Row, names: Map<string, string>): unknown;
}

const notDeleted = { deletedAt: null } as const;

function edited(actor: Actor, source: ItemSource = 'person') {
  return {
    status: 'accepted' as const,
    source,
    updatedByType: actor.type,
    updatedByUserId: actor.userId,
  };
}

const services: ItemKind<
  BrainService,
  typeof createBrainServiceRequestSchema,
  typeof updateBrainServiceRequestSchema
> = {
  kind: 'service',
  itemSchema: brainServiceSchema,
  listSchema: brainServiceListSchema,
  createSchema: createBrainServiceRequestSchema,
  updateSchema: updateBrainServiceRequestSchema,
  count: (db) => db.brainService.count({ where: notDeleted }),
  find: (db, id) => db.brainService.findFirst({ where: { id } }),
  list: (db, where, take) => db.brainService.findMany({ where, orderBy: { id: 'asc' }, take }),
  create: (tx, input, actor, source) =>
    tx.brainService.create({
      data: {
        businessId: getContext().requireBusinessId(),
        ...edited(actor, source),
        name: input.name,
        description: input.description ?? null,
        priceAmountMinor:
          input.price === undefined || input.price === null
            ? null
            : BigInt(input.price.amountMinor),
        priceCurrency: input.price?.currency ?? null,
        priceNote: input.priceNote ?? null,
      },
    }),
  update: (tx, row, input, actor) =>
    tx.brainService.update({
      where: { id: row.id },
      data: {
        ...edited(actor),
        ...definedOnly({
          name: input.name,
          description: input.description,
          priceNote: input.priceNote,
        }),
        ...(input.price === undefined
          ? {}
          : {
              priceAmountMinor: input.price === null ? null : BigInt(input.price.amountMinor),
              priceCurrency: input.price?.currency ?? null,
            }),
      },
    }),
  setDeleted: (tx, id, deletedAt, actor) =>
    tx.brainService.update({
      where: { id },
      data: { deletedAt, updatedByType: actor.type, updatedByUserId: actor.userId },
    }),
  toResponse: toServiceResponse,
};

const offers: ItemKind<
  BrainOffer,
  typeof createBrainOfferRequestSchema,
  typeof updateBrainOfferRequestSchema
> = {
  kind: 'offer',
  itemSchema: brainOfferSchema,
  listSchema: brainOfferListSchema,
  createSchema: createBrainOfferRequestSchema,
  updateSchema: updateBrainOfferRequestSchema,
  count: (db) => db.brainOffer.count({ where: notDeleted }),
  find: (db, id) => db.brainOffer.findFirst({ where: { id } }),
  list: (db, where, take) => db.brainOffer.findMany({ where, orderBy: { id: 'asc' }, take }),
  create: (tx, input, actor, source) =>
    tx.brainOffer.create({
      data: {
        businessId: getContext().requireBusinessId(),
        ...edited(actor, source),
        title: input.title,
        description: input.description ?? null,
        startsOn: toDbDate(input.startsOn ?? null),
        endsOn: toDbDate(input.endsOn ?? null),
      },
    }),
  update: async (tx, row, input, actor) => {
    // The order check of the request covers both dates only when both are sent.
    const startsOn = input.startsOn === undefined ? row.startsOn : toDbDate(input.startsOn);
    const endsOn = input.endsOn === undefined ? row.endsOn : toDbDate(input.endsOn);
    if (startsOn !== null && endsOn !== null && startsOn > endsOn) {
      throw new ValidationError('The request is invalid.', {
        details: {
          issues: [{ path: 'endsOn', code: 'custom', message: 'The offer ends before it starts' }],
        },
      });
    }
    return tx.brainOffer.update({
      where: { id: row.id },
      data: {
        ...edited(actor),
        ...definedOnly({ title: input.title, description: input.description }),
        startsOn,
        endsOn,
      },
    });
  },
  setDeleted: (tx, id, deletedAt, actor) =>
    tx.brainOffer.update({
      where: { id },
      data: { deletedAt, updatedByType: actor.type, updatedByUserId: actor.userId },
    }),
  toResponse: toOfferResponse,
};

const audiences: ItemKind<
  BrainAudience,
  typeof createBrainAudienceRequestSchema,
  typeof updateBrainAudienceRequestSchema
> = {
  kind: 'audience',
  itemSchema: brainAudienceSchema,
  listSchema: brainAudienceListSchema,
  createSchema: createBrainAudienceRequestSchema,
  updateSchema: updateBrainAudienceRequestSchema,
  count: (db) => db.brainAudience.count({ where: notDeleted }),
  find: (db, id) => db.brainAudience.findFirst({ where: { id } }),
  list: (db, where, take) => db.brainAudience.findMany({ where, orderBy: { id: 'asc' }, take }),
  create: (tx, input, actor, source) =>
    tx.brainAudience.create({
      data: {
        businessId: getContext().requireBusinessId(),
        ...edited(actor, source),
        name: input.name,
        description: input.description ?? null,
      },
    }),
  update: (tx, row, input, actor) =>
    tx.brainAudience.update({
      where: { id: row.id },
      data: {
        ...edited(actor),
        ...definedOnly({ name: input.name, description: input.description }),
      },
    }),
  setDeleted: (tx, id, deletedAt, actor) =>
    tx.brainAudience.update({
      where: { id },
      data: { deletedAt, updatedByType: actor.type, updatedByUserId: actor.userId },
    }),
  toResponse: toAudienceResponse,
};

export function limitReached(kind: BrainItemKind): ConflictError {
  return new ConflictError(`This business already has the most ${kind}s allowed.`, {
    details: { reason: 'limit_reached', limit: ITEM_LIMITS[kind] },
  });
}

async function respond<Row extends ItemRow>(
  res: Parameters<RequestHandler>[1],
  spec: ItemKind<Row, z.ZodType, z.ZodType>,
  row: Row,
  status = 200,
): Promise<void> {
  sendJson(res, spec.itemSchema, spec.toResponse(row, await itemNames([row])), status);
}

/** Path params: `:serviceId`, `:offerId` or `:audienceId`, by kind. */
type ItemParams = Record<string, string>;

function itemIdOf(req: Request<ItemParams>, kind: BrainItemKind): string {
  const itemId = req.params[`${kind}Id`];
  if (itemId === undefined || !UUID.test(itemId)) throw new NotFoundError();
  return itemId.toLowerCase();
}

export interface BrainItemHandlers {
  list: RequestHandler;
  create: RequestHandler;
  update: RequestHandler<ItemParams>;
  remove: RequestHandler<ItemParams>;
  restore: RequestHandler<ItemParams>;
}

function handlers<Row extends ItemRow, C extends z.ZodType, U extends z.ZodType>(
  spec: ItemKind<Row, C, U>,
  deps: RouteDependencies,
): BrainItemHandlers {
  const entity = (id: string) => ({ type: `brain_${spec.kind}`, id });
  const generic = spec as unknown as ItemKind<Row, z.ZodType, z.ZodType>;

  const list: RequestHandler = async (req, res) => {
    const query = parseInput(listBrainItemsQuerySchema, req.query);
    const rows = await spec.list(
      getContext().db,
      {
        deletedAt: null,
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.cursor === undefined ? {} : { id: { gt: query.cursor } }),
      },
      query.limit + 1,
    );
    const page = rows.slice(0, query.limit);
    const names = await itemNames(page);
    sendJson(res, spec.listSchema, {
      data: page.map((row) => spec.toResponse(row, names)),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    });
  };

  const create: RequestHandler = async (req, res) => {
    const input = parseInput(spec.createSchema, req.body);
    const row = await runSerializable(getContext().db, async (tx) => {
      if ((await spec.count(tx)) >= ITEM_LIMITS[spec.kind]) throw limitReached(spec.kind);
      const created = await spec.create(tx, input, currentActor(), 'person');
      await recordActivity('brain.item_created', entity(created.id), null, { kind: spec.kind }, tx);
      await queueBrainChanged(tx);
      return created;
    });
    await respond(res, generic, row, 201);
  };

  const update: RequestHandler<ItemParams> = async (req, res) => {
    const id = itemIdOf(req, spec.kind);
    const input = parseInput(spec.updateSchema, req.body);
    const row = await runSerializable(getContext().db, async (tx) => {
      const existing = await spec.find(tx, id);
      if (existing === null || existing.deletedAt !== null) throw new NotFoundError();
      const updated = await spec.update(tx, existing, input, currentActor());
      await recordActivity(
        'brain.item_updated',
        entity(id),
        null,
        { kind: spec.kind, wasDraft: existing.status === 'draft' },
        tx,
      );
      await queueBrainChanged(tx);
      return updated;
    });
    await respond(res, generic, row);
  };

  const remove: RequestHandler<ItemParams> = async (req, res) => {
    const id = itemIdOf(req, spec.kind);
    await runSerializable(getContext().db, async (tx) => {
      const existing = await spec.find(tx, id);
      if (existing === null || existing.deletedAt !== null) throw new NotFoundError();
      await spec.setDeleted(tx, id, deps.now(), currentActor());
      await recordActivity('brain.item_deleted', entity(id), null, { kind: spec.kind }, tx);
      if (existing.status === 'accepted') await queueBrainChanged(tx);
    });
    sendNoContent(res);
  };

  const restore: RequestHandler<ItemParams> = async (req, res) => {
    const id = itemIdOf(req, spec.kind);
    const row = await runSerializable(getContext().db, async (tx) => {
      const existing = await spec.find(tx, id);
      if (existing === null) throw new NotFoundError();
      if (existing.deletedAt === null) return existing; // Not deleted: same result.
      if (deps.now().getTime() - existing.deletedAt.getTime() > RESTORE_WINDOW_MS) {
        throw new ConflictError('This was deleted more than 30 days ago and cannot be restored.', {
          details: { reason: 'restore_window_passed' },
        });
      }
      if ((await spec.count(tx)) >= ITEM_LIMITS[spec.kind]) throw limitReached(spec.kind);
      const restored = await spec.setDeleted(tx, id, null, currentActor());
      await recordActivity('brain.item_restored', entity(id), null, { kind: spec.kind }, tx);
      if (restored.status === 'accepted') await queueBrainChanged(tx);
      return restored;
    });
    await respond(res, generic, row);
  };

  return { list, create, update, remove, restore };
}

export function brainItemHandlers(
  deps: RouteDependencies,
): Record<BrainItemKind, BrainItemHandlers> {
  return {
    service: handlers(services, deps),
    offer: handlers(offers, deps),
    audience: handlers(audiences, deps),
  };
}

const KINDS = { service: services, offer: offers, audience: audiences } as const;

/** How many items of `kind` count towards ITEM_LIMITS (not deleted, drafts included). */
export function countItems(db: BrainDb, kind: BrainItemKind): Promise<number> {
  return KINDS[kind].count(db);
}

/**
 * Creates one accepted item from a confirmed found item (`source: ai`). `input` was validated with
 * foundItemValueSchema for its kind. The caller checks the limit and writes the activity log.
 */
export async function createConfirmedItem(
  tx: TenantTransaction,
  kind: BrainItemKind,
  input: unknown,
): Promise<{ id: string }> {
  const spec = KINDS[kind] as unknown as ItemKind<ItemRow, z.ZodType, z.ZodType>;
  const row = await spec.create(tx, spec.createSchema.parse(input), currentActor(), 'ai');
  return { id: row.id };
}
