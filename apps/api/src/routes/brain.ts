/**
 * Business Brain fields, drafts and completeness (Week 2 plan day 8; contracts shared/brain.ts; D17):
 *   GET  /businesses/{businessId}/brain                 (any member)
 *   PATCH /businesses/{businessId}/brain                (drafts.write: Owner, Admin, Editor)
 *   GET  /businesses/{businessId}/brain/completeness    (any member)
 *   POST /businesses/{businessId}/brain/drafts/accept   (drafts.write, Idempotency-Key)
 *   POST /businesses/{businessId}/brain/drafts/reject   (drafts.write, Idempotency-Key)
 *   POST /businesses/{businessId}/brain/fields/{fieldKey}/write  (drafts.write, Idempotency-Key; day 9)
 *
 * Accepted values live in business_brain.fields; drafts in brain_drafts. Every change is one
 * serializable transaction (read, change some keys, write: two edits to different fields never lose
 * each other) that also writes the activity log and, when accepted content changed, queues the
 * `brain.changed` job (outbox) that re-embeds the search memory. Drafts are never embedded.
 *
 * Services, offers and audiences: brain-items.ts.
 */
import {
  BRAIN_FIELD_VALUE_SCHEMAS,
  brainCompletenessSchema,
  brainDraftDecisionRequestSchema,
  brainFieldKeySchema,
  brainWriteRequestSchema,
  brainWriteResponseSchema,
  brainDraftDecisionResultSchema,
  brainSchema,
  updateBrainRequestSchema,
  type BrainDraftDecisionRequest,
  type BrainFieldKey,
  type BrainItem,
} from '@marketing-os/contracts';
import { randomUUIDv7 } from 'node:crypto';
import { isAiWritable } from '@marketing-os/ai';
import {
  ConflictError,
  getContext,
  NotFoundError,
  recordActivity,
  ValidationError,
} from '@marketing-os/core';
import { classifyDatabaseError, runSerializable, type TenantTransaction } from '@marketing-os/db';
import { brainChangedJob, enqueueInTransaction } from '@marketing-os/queue';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import {
  buildBrainResponse,
  completenessOf,
  currentActor,
  ensureBrain,
  fieldsJson,
  itemNames,
  storedField,
  toAudienceResponse,
  toOfferResponse,
  toServiceResponse,
} from '../services/brain.js';
import { readStoredBrainFields, type StoredBrainFields } from '@marketing-os/core';
import { aiWriteInProgress, BRAIN_WRITE_ACTION } from '../services/brain-write.js';
import type { RouteDependencies } from './deps.js';

export function draftSuperseded(): ConflictError {
  return new ConflictError(
    'This draft was replaced or already decided. Reload to see the latest.',
    {
      details: { reason: 'draft_superseded' },
    },
  );
}

/** Queues the search-memory refresh in the same transaction as the accepted change. */
export async function queueBrainChanged(tx: TenantTransaction): Promise<void> {
  const ctx = getContext();
  await enqueueInTransaction(tx, brainChangedJob, {
    businessId: ctx.requireBusinessId(),
    correlationId: ctx.correlationId,
    ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
  });
}

export const getBrainHandler: RequestHandler = async (_req, res) => {
  sendJson(res, brainSchema, await buildBrainResponse(getContext().db));
};

export const getBrainCompletenessHandler: RequestHandler = async (_req, res) => {
  const brain = await ensureBrain(getContext().db);
  sendJson(res, brainCompletenessSchema, completenessOf(readStoredBrainFields(brain.fields)));
};

export function updateBrainHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(updateBrainRequestSchema, req.body);
    const changes = Object.entries(input.fields) as [BrainFieldKey, unknown][];
    const ctx = getContext();
    await runSerializable(ctx.db, async (tx) => {
      const brain = await ensureBrain(tx);
      const now = deps.now();
      const cleared = new Set(changes.filter(([, value]) => value === null).map(([key]) => key));
      const fields = Object.fromEntries(
        Object.entries(readStoredBrainFields(brain.fields)).filter(
          ([key]) => !cleared.has(key as BrainFieldKey),
        ),
      ) as StoredBrainFields;
      for (const [key, value] of changes) {
        if (value !== null) fields[key] = storedField(value, 'person', now);
      }
      await tx.businessBrain.update({
        where: { id: brain.id },
        data: { fields: fieldsJson(fields) },
      });
      // A hand edit discards the field's pending draft (it was written for the old value).
      await tx.brainDraft.updateMany({
        where: { status: 'pending', fieldKey: { in: changes.map(([key]) => key) } },
        data: { status: 'superseded', decidedAt: now },
      });
      await recordActivity(
        'brain.updated',
        { type: 'brain', id: brain.id },
        null,
        {
          fields: changes.map(([key]) => key),
          cleared: changes.filter(([, value]) => value === null).map(([key]) => key),
        },
        tx,
      );
      await queueBrainChanged(tx);
    });
    sendJson(res, brainSchema, await buildBrainResponse(ctx.db));
  };
}

// ---- Accept and reject drafts ---------------------------------------------------------------------

type Decision = 'accept' | 'reject';

type ItemRef =
  | { kind: 'service'; id: string; status: 'accepted' | 'draft'; deleted: boolean }
  | { kind: 'offer'; id: string; status: 'accepted' | 'draft'; deleted: boolean }
  | { kind: 'audience'; id: string; status: 'accepted' | 'draft'; deleted: boolean };

const itemSelect = { id: true, status: true, deletedAt: true } as const;

async function findItems(
  tx: TenantTransaction,
  body: BrainDraftDecisionRequest,
): Promise<ItemRef[]> {
  const where =
    'all' in body
      ? { status: 'draft' as const, deletedAt: null }
      : { id: { in: body.items ?? [] } };
  if (!('all' in body) && (body.items ?? []).length === 0) return [];
  const [services, offers, audiences] = await Promise.all([
    tx.brainService.findMany({ where, select: itemSelect, orderBy: { id: 'asc' } }),
    tx.brainOffer.findMany({ where, select: itemSelect, orderBy: { id: 'asc' } }),
    tx.brainAudience.findMany({ where, select: itemSelect, orderBy: { id: 'asc' } }),
  ]);
  const ref =
    (kind: ItemRef['kind']) =>
    (row: { id: string; status: 'accepted' | 'draft'; deletedAt: Date | null }): ItemRef => ({
      kind,
      id: row.id,
      status: row.status,
      deleted: row.deletedAt !== null,
    });
  const found = [
    ...services.map(ref('service')),
    ...offers.map(ref('offer')),
    ...audiences.map(ref('audience')),
  ];
  if (!('all' in body) && new Set(found.map((item) => item.id)).size !== new Set(body.items).size) {
    throw new NotFoundError();
  }
  return found;
}

async function findFieldDrafts(tx: TenantTransaction, body: BrainDraftDecisionRequest) {
  if ('all' in body) {
    return tx.brainDraft.findMany({ where: { status: 'pending' }, orderBy: { id: 'asc' } });
  }
  const ids = [...new Set(body.fieldDrafts ?? [])];
  if (ids.length === 0) return [];
  const rows = await tx.brainDraft.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } });
  if (rows.length !== ids.length) throw new NotFoundError();
  return rows;
}

async function setItemStatus(
  tx: TenantTransaction,
  item: ItemRef,
  decision: Decision,
  now: Date,
): Promise<void> {
  const actor = currentActor();
  const data =
    decision === 'accept'
      ? { status: 'accepted' as const, updatedByType: actor.type, updatedByUserId: actor.userId }
      : { deletedAt: now, updatedByType: actor.type, updatedByUserId: actor.userId };
  switch (item.kind) {
    case 'service':
      await tx.brainService.update({ where: { id: item.id }, data });
      break;
    case 'offer':
      await tx.brainOffer.update({ where: { id: item.id }, data });
      break;
    case 'audience':
      await tx.brainAudience.update({ where: { id: item.id }, data });
      break;
  }
}

async function acceptedItemResponses(items: readonly ItemRef[]): Promise<BrainItem[]> {
  const db = getContext().db;
  const ids = (kind: ItemRef['kind']) =>
    items.filter((item) => item.kind === kind).map((item) => item.id);
  const [services, offers, audiences] = await Promise.all([
    db.brainService.findMany({ where: { id: { in: ids('service') } }, orderBy: { id: 'asc' } }),
    db.brainOffer.findMany({ where: { id: { in: ids('offer') } }, orderBy: { id: 'asc' } }),
    db.brainAudience.findMany({ where: { id: { in: ids('audience') } }, orderBy: { id: 'asc' } }),
  ]);
  const names = await itemNames([...services, ...offers, ...audiences]);
  return [
    ...services.map((row) => toServiceResponse(row, names)),
    ...offers.map((row) => toOfferResponse(row, names)),
    ...audiences.map((row) => toAudienceResponse(row, names)),
  ];
}

function decideDraftsHandler(deps: RouteDependencies, decision: Decision): RequestHandler {
  return async (req, res) => {
    const body = parseInput(brainDraftDecisionRequestSchema, req.body);
    const ctx = getContext();
    const outcome = await runSerializable(ctx.db, async (tx) => {
      const now = deps.now();
      const drafts = await findFieldDrafts(tx, body);
      const items = await findItems(tx, body);
      const done = decision === 'accept' ? 'accepted' : 'rejected';
      let decided = 0;
      let contentChanged = false;
      const changedItems: ItemRef[] = [];

      const brain = await ensureBrain(tx);
      const fields = readStoredBrainFields(brain.fields);
      for (const draft of drafts) {
        if (draft.status === done) continue; // Same decision again: nothing changes.
        if (draft.status !== 'pending') throw draftSuperseded();
        const key = draft.fieldKey as BrainFieldKey;
        if (decision === 'accept') {
          const value = BRAIN_FIELD_VALUE_SCHEMAS[key].safeParse(draft.value);
          // A draft that no longer fits its field (changed shape) cannot be accepted unseen.
          if (!value.success) throw draftSuperseded();
          fields[key] = storedField(value.data, 'ai', now);
          contentChanged = true;
        }
        await tx.brainDraft.update({
          where: { id: draft.id },
          data: { status: done, decidedAt: now, decidedByUserId: ctx.userId ?? null },
        });
        await recordActivity(
          `brain.draft_${done}`,
          { type: 'brain_draft', id: draft.id },
          null,
          { field: key },
          tx,
        );
        decided += 1;
      }
      if (contentChanged) {
        await tx.businessBrain.update({
          where: { id: brain.id },
          data: { fields: fieldsJson(fields) },
        });
      }

      for (const item of items) {
        const already =
          decision === 'accept'
            ? item.status === 'accepted' && !item.deleted
            : item.status === 'draft' && item.deleted;
        if (already) continue;
        if (item.status !== 'draft' || item.deleted) throw draftSuperseded();
        await setItemStatus(tx, item, decision, now);
        await recordActivity(
          `brain.draft_${done}`,
          { type: `brain_${item.kind}`, id: item.id },
          null,
          { kind: item.kind },
          tx,
        );
        if (decision === 'accept') contentChanged = true;
        changedItems.push(item);
        decided += 1;
      }
      if (contentChanged) await queueBrainChanged(tx);
      return { decided, changedItems };
    });

    sendJson(res, brainDraftDecisionResultSchema, {
      decidedCount: outcome.decided,
      brain: await buildBrainResponse(ctx.db),
      acceptedItems: decision === 'accept' ? await acceptedItemResponses(outcome.changedItems) : [],
      rejectedItemIds: decision === 'reject' ? outcome.changedItems.map((item) => item.id) : [],
    });
  };
}

export const acceptBrainDraftsHandler = (deps: RouteDependencies): RequestHandler =>
  decideDraftsHandler(deps, 'accept');
export const rejectBrainDraftsHandler = (deps: RouteDependencies): RequestHandler =>
  decideDraftsHandler(deps, 'reject');

// ---- Write with AI (day 9) --------------------------------------------------------------------------

/**
 * POST …/brain/fields/{fieldKey}/write (drafts.write, Idempotency-Key): queues `brain.write` through
 * the gateway (action brain.write_field, services/brain-write.ts) and answers 202 { jobId }.
 * Unknown field 404; a field without Write with AI 400 (`field_not_ai_writable`); a write already
 * queued or running for the field 409 `ai_write_in_progress` with its jobId.
 */
export function writeBrainFieldHandler(
  deps: RouteDependencies,
): RequestHandler<{ fieldKey: string }> {
  return async (req, res) => {
    const key = brainFieldKeySchema.safeParse(req.params.fieldKey);
    if (!key.success) throw new NotFoundError();
    const fieldKey = key.data;
    if (!isAiWritable(fieldKey)) {
      throw new ValidationError('Write with AI is not offered for this field.', {
        details: {
          issues: [
            {
              path: 'fieldKey',
              code: 'field_not_ai_writable',
              message: 'Write with AI is not offered for this field',
            },
          ],
        },
      });
    }
    const body = parseInput(brainWriteRequestSchema, req.body ?? {});
    const ctx = getContext();
    let result;
    try {
      result = await deps.gateway.execute({
        type: BRAIN_WRITE_ACTION,
        input: { ...body, fieldKey, writeId: randomUUIDv7() },
      });
    } catch (error) {
      // Two requests at the same moment: the partial unique index lets one lock win.
      if (classifyDatabaseError(error) === 'conflict') {
        const active = await ctx.db.brainFieldWrite.findFirst({
          where: { fieldKey, active: true },
          select: { jobId: true },
        });
        throw aiWriteInProgress(active?.jobId);
      }
      throw error;
    }
    if (result.outcome !== 'queued') throw new Error('Write with AI never waits for approval.');
    sendJson(res, brainWriteResponseSchema, { jobId: result.jobId }, 202);
  };
}
