/**
 * Brochures (Week 2 plan day 9; contracts shared/brain-sources.ts; D17, D20):
 *   POST   …/brain/brochures                          (drafts.write, Idempotency-Key) 201 { brochure, upload }
 *   POST   …/brain/brochures/{brochureId}/complete    (drafts.write) 202 brochure
 *   GET    …/brain/brochures/{brochureId}             (any member)
 *   GET    …/brain/brochures/{brochureId}/found-items (any member)
 *   POST   …/brain/brochures/{brochureId}/confirm     (drafts.write, Idempotency-Key)
 *   DELETE …/brain/brochures/{brochureId}             (drafts.write) 204; the file is deleted
 *
 * - The storage key is chosen here (`businesses/{businessId}/brochures/{brochureId}/original.<ext>`,
 *   never the user's file name) and is never returned (D20). The file name is kept for display.
 * - Create schedules `brain.brochure_cleanup` an hour later through scheduleTask (rule 8): an upload
 *   still not completed then fails as `upload_expired` and its file is removed.
 * - Complete checks the file exists with the declared size (else `failed` / `upload_missing`) and
 *   queues `brain.brochure_extract`; the worker checks the real type from the first bytes.
 * - Confirm works as for the website (services/found-items.ts): 409 `invalid_state` before `ready`,
 *   409 `already_confirmed` the second time.
 */
import {
  BROCHURE_FILE_TYPES,
  brochureSchema,
  confirmFoundItemsRequestSchema,
  confirmFoundItemsResultSchema,
  createBrochureRequestSchema,
  createBrochureResponseSchema,
  foundItemsSchema,
  type Brochure,
} from '@marketing-os/contracts';
import { randomUUIDv7 } from 'node:crypto';
import {
  ConflictError,
  getContext,
  InternalError,
  NotFoundError,
  recordActivity,
} from '@marketing-os/core';
import { runSerializable, type BrainBrochure } from '@marketing-os/db';
import {
  BROCHURE_UPLOAD_EXPIRY_MS,
  brainBrochureCleanupJob,
  brainBrochureExtractJob,
  enqueueInTransaction,
  scheduleTask,
} from '@marketing-os/queue';
import { assertKeyInBusiness } from '@marketing-os/storage';
import type { Request, RequestHandler } from 'express';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import { buildBrainResponse } from '../services/brain.js';
import { buildFoundItems, confirmFoundItems, countFoundItems } from '../services/found-items.js';
import { queueBrainChanged } from './brain.js';
import type { RouteDependencies } from './deps.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The fixed object name per accepted type (never the user's file name). */
const OBJECT_NAMES: Readonly<Record<string, string>> = {
  'application/pdf': 'original.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'original.docx',
  'text/plain': 'original.txt',
};

type BrochureParams = { brochureId: string };

function brochureIdOf(req: Request<BrochureParams>): string {
  const id = req.params.brochureId;
  if (!UUID.test(id)) throw new NotFoundError();
  return id.toLowerCase();
}

function conflict(message: string, reason: 'invalid_state' | 'already_confirmed'): ConflictError {
  return new ConflictError(message, { details: { reason } });
}

const entity = (id: string) => ({ type: 'brain_brochure', id });

async function toBrochure(row: BrainBrochure): Promise<Brochure> {
  const foundCount =
    row.status === 'ready' ? await countFoundItems(getContext().db, { brochureId: row.id }) : 0;
  return {
    id: row.id,
    fileName: row.fileName,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    failureReason: (row.failureReason as Brochure['failureReason']) ?? null,
    jobId: row.status === 'extracting' ? row.jobId : null,
    foundCount,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

async function findBrochure(id: string): Promise<BrainBrochure> {
  const row = await getContext().db.brainBrochure.findFirst({ where: { id } });
  if (row === null) throw new NotFoundError();
  return row;
}

function jobPayloadBase() {
  const ctx = getContext();
  return {
    businessId: ctx.requireBusinessId(),
    correlationId: ctx.correlationId,
    ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
  };
}

export function createBrochureHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(createBrochureRequestSchema, req.body);
    const ctx = getContext();
    const id = randomUUIDv7();
    const name = OBJECT_NAMES[input.contentType];
    // Not reached: the schema allows these types only.
    if (name === undefined) throw new InternalError('No object name for this file type.');
    // Checks type and size again before signing; storage down is 503 before any row exists.
    const { key, upload } = await deps.storage.createUpload({
      area: 'brochures',
      objectId: id,
      name,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      allowed: BROCHURE_FILE_TYPES,
    });
    const row = await ctx.db.$transaction(async (tx) => {
      const created = await tx.brainBrochure.create({
        data: {
          id,
          businessId: ctx.requireBusinessId(),
          fileName: input.fileName,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
          storageKey: key,
          createdByUserId: ctx.userId ?? null,
        },
      });
      await scheduleTask(
        tx,
        brainBrochureCleanupJob,
        { ...jobPayloadBase(), brochureId: id },
        {
          runAt: new Date(deps.now().getTime() + BROCHURE_UPLOAD_EXPIRY_MS),
          module: 'brain',
          title: 'Remove an unfinished brochure upload',
        },
      );
      await recordActivity(
        'brain.brochure_added',
        entity(id),
        null,
        { contentType: input.contentType, sizeBytes: input.sizeBytes },
        tx,
      );
      return created;
    });
    sendJson(res, createBrochureResponseSchema, { brochure: await toBrochure(row), upload }, 201);
  };
}

export function completeBrochureHandler(deps: RouteDependencies): RequestHandler<BrochureParams> {
  return async (req, res) => {
    const id = brochureIdOf(req);
    const ctx = getContext();
    const row = await findBrochure(id);
    if (row.status !== 'uploading') {
      throw conflict('This upload was already completed or has ended.', 'invalid_state');
    }
    const key = assertKeyInBusiness(row.storageKey, ctx.requireBusinessId());
    const object = await deps.storage.confirmUpload(key, row.sizeBytes);

    await ctx.db.$transaction(async (tx) => {
      if (object === null) {
        const failed = await tx.brainBrochure.updateMany({
          where: { id, status: 'uploading' },
          data: { status: 'failed', failureReason: 'upload_missing', finishedAt: deps.now() },
        });
        if (failed.count === 0) {
          throw conflict('This upload was already completed or has ended.', 'invalid_state');
        }
        await recordActivity(
          'brain.brochure_failed',
          entity(id),
          null,
          { reason: 'upload_missing' },
          tx,
        );
        return;
      }
      // Only one complete wins (a second one at the same moment is 409).
      const started = await tx.brainBrochure.updateMany({
        where: { id, status: 'uploading' },
        data: { status: 'extracting' },
      });
      if (started.count === 0) {
        throw conflict('This upload was already completed or has ended.', 'invalid_state');
      }
      const { jobId } = await enqueueInTransaction(tx, brainBrochureExtractJob, {
        ...jobPayloadBase(),
        brochureId: id,
      });
      await tx.brainBrochure.update({ where: { id }, data: { jobId } });
    });
    sendJson(res, brochureSchema, await toBrochure(await findBrochure(id)), 202);
  };
}

export const getBrochureHandler: RequestHandler<BrochureParams> = async (req, res) => {
  sendJson(res, brochureSchema, await toBrochure(await findBrochure(brochureIdOf(req))));
};

export const getBrochureFoundItemsHandler: RequestHandler<BrochureParams> = async (req, res) => {
  const row = await findBrochure(brochureIdOf(req));
  const card =
    row.status === 'ready'
      ? await buildFoundItems(
          getContext().db,
          { brochureId: row.id },
          {
            sourceOf: () => ({ type: 'file', fileName: row.fileName }),
            confirmedAt: row.confirmedAt,
            confirmedByUserId: row.confirmedByUserId,
          },
        )
      : { groups: [], confirmedAt: null, confirmedBy: null };
  sendJson(res, foundItemsSchema, card);
};

export function confirmBrochureHandler(deps: RouteDependencies): RequestHandler<BrochureParams> {
  return async (req, res) => {
    const id = brochureIdOf(req);
    const body = parseInput(confirmFoundItemsRequestSchema, req.body);
    const ctx = getContext();
    const saved = await runSerializable(ctx.db, async (tx) => {
      const row = await tx.brainBrochure.findFirst({ where: { id } });
      if (row === null) throw new NotFoundError();
      if (row.confirmedAt !== null) {
        throw conflict('These items were already confirmed.', 'already_confirmed');
      }
      if (row.status !== 'ready') {
        throw conflict('This brochure has not finished reading yet.', 'invalid_state');
      }
      const now = deps.now();
      const result = await confirmFoundItems(tx, { brochureId: id }, body, now);
      await tx.brainBrochure.update({
        where: { id },
        data: { confirmedAt: now, confirmedByUserId: ctx.userId ?? null },
      });
      await recordActivity('brain.found_items_confirmed', entity(id), null, result, tx);
      if (result.savedFields + result.savedItems > 0) await queueBrainChanged(tx);
      return result;
    });
    sendJson(res, confirmFoundItemsResultSchema, {
      ...saved,
      brain: await buildBrainResponse(ctx.db),
    });
  };
}

export function deleteBrochureHandler(deps: RouteDependencies): RequestHandler<BrochureParams> {
  return async (req, res) => {
    const id = brochureIdOf(req);
    const ctx = getContext();
    const row = await findBrochure(id);
    // The file first: when storage is down this is a 503 and the row stays, so a retry finishes it.
    await deps.storage.deleteObject('brochures', id);
    await ctx.db.$transaction(async (tx) => {
      const deleted = await tx.brainBrochure.deleteMany({ where: { id } });
      if (deleted.count === 0) return; // Deleted at the same moment by another request.
      await recordActivity('brain.brochure_deleted', entity(id), null, { status: row.status }, tx);
    });
    sendNoContent(res);
  };
}
