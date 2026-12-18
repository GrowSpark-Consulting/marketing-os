/**
 * Mock handlers for the Business Brain (contracts shared/brain.ts, D17): the Brain, hand edits,
 * completeness, accepting and rejecting AI drafts, Write with AI, and services, offers and
 * audiences. Brochures are in brochures.ts (same `brain` group).
 *
 * Needs the `accounts` group (sign-in and businesses) and the `ai` group (GET …/jobs/{jobId}, where
 * a Write with AI job reports its draft). Same order of checks as the API: 401, 404 (not a member,
 * another business's item or draft), 403 (role), 400, 409.
 */
import {
  BRAIN_FIELD_KEYS,
  BRAIN_FIELD_VALUE_SCHEMAS,
  BRAIN_WRITE_TASK,
  ITEM_LIMITS,
  brainAudienceListSchema,
  brainAudienceSchema,
  brainCompletenessSchema,
  brainDraftDecisionRequestSchema,
  brainDraftDecisionResultSchema,
  brainFieldDefinition,
  brainFieldKeySchema,
  brainItemSchema,
  brainOfferListSchema,
  brainOfferSchema,
  brainSchema,
  brainServiceListSchema,
  brainServiceSchema,
  brainWriteRequestSchema,
  brainWriteResponseSchema,
  createBrainAudienceRequestSchema,
  createBrainOfferRequestSchema,
  createBrainServiceRequestSchema,
  listBrainItemsQuerySchema,
  updateBrainAudienceRequestSchema,
  updateBrainOfferRequestSchema,
  updateBrainRequestSchema,
  updateBrainServiceRequestSchema,
  type BrainFieldKey,
  type BrainItemKind,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import {
  addMockAiJob,
  admit,
  getMockAi,
  registerMockJobKind,
  settleMockJob,
  type MockAiJob,
} from './ai';
import {
  actorFor,
  activeItems,
  completenessOf,
  fieldOf,
  getMockBrain,
  getMockBrainData,
  hasAcceptedValue,
  setFieldDraft,
  setFieldValue,
  toBrain,
  toItem,
  type MockBrainItem,
} from './brain-state';
import { brochureHandlers } from './brochures';
import { getMockDb, saveMockDb, uuidv7, type MockDb } from './db';
import {
  MockApiError,
  conflict,
  handle,
  noContent,
  notFound,
  ok,
  parseInput,
  readBody,
} from './respond';
import { storageHandlers } from './storage';

const API = `${API_BASE_URL}/api/v1`;
const BRAIN = `${API}/businesses/:businessId/brain`;
const RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function brainContext(request: Request, businessId: string) {
  const db = getMockDb();
  const auth = authenticate(request, db);
  const { business, role } = requireBusiness(db, auth, businessId);
  return { db, auth, business, role, brain: getMockBrain(db, business.id) };
}

function forgetWrite(brain: ReturnType<typeof getMockBrain>, jobId: string): void {
  brain.writes = Object.fromEntries(Object.entries(brain.writes).filter(([id]) => id !== jobId));
}

/** Finishes Write with AI jobs whose time is up, so their drafts show on GET …/brain too. */
function settleWrites(db: MockDb, brain: ReturnType<typeof getMockBrain>): void {
  for (const jobId of Object.keys(brain.writes)) {
    const job = getMockAi(db).jobs.find((j) => j.id === jobId);
    if (job === undefined) forgetWrite(brain, jobId);
    else settleMockJob(db, job);
  }
}

function queryOf(request: Request): Record<string, string> {
  return Object.fromEntries(new URL(request.url).searchParams.entries());
}

// ---- Write with AI ---------------------------------------------------------------------------------

/**
 * What the mock AI writes for a field: a short text built from the Brain's accepted values. With
 * neither a description nor what the business sells there is nothing to go on: `draft: null`.
 */
function mockWrite(
  db: MockDb,
  businessId: string,
  key: BrainFieldKey,
  instruction: string | null,
): unknown {
  const brain = getMockBrain(db, businessId);
  const text = (k: BrainFieldKey) => {
    const value = fieldOf(brain, k).value;
    return typeof value === 'string' ? value : null;
  };
  const name = text('profile.businessName') ?? 'your business';
  const about = text('profile.description') ?? text('profile.offerings');
  if (about === null) return null;
  const city = text('locations.city');
  const shorter = instruction?.toLowerCase().includes('short') ?? false;
  const samples: Partial<Record<BrainFieldKey, unknown>> = {
    'profile.tagline': shorter
      ? `${name}: care you can trust.`
      : `${name}${city ? ` in ${city}` : ''}: friendly, reliable and here for you.`,
    'profile.description': shorter ? about.slice(0, 160) : `${about} We take time to listen.`,
    'profile.offerings': about,
    'profile.customers': `People${city ? ` in and around ${city}` : ''} who want ${about.slice(0, 80).toLowerCase()}`,
    'profile.differentiator': `${name} explains every option clearly and never rushes a visit.`,
    'tone.wordsToUse': ['friendly', 'trusted', 'clear'],
    'tone.wordsToAvoid': ['cheap', 'guaranteed'],
  };
  const value = samples[key] ?? `${name}: ${about}`.slice(0, 140);
  // Keep the mock honest: the draft must fit the field (e.g. a 150-character tagline).
  const parsed = BRAIN_FIELD_VALUE_SCHEMAS[key].safeParse(value);
  return parsed.success ? parsed.data : null;
}

registerMockJobKind(BRAIN_WRITE_TASK, (db: MockDb, job: MockAiJob) => {
  const brain = getMockBrain(db, job.businessId);
  const write = brain.writes[job.id];
  if (write === undefined) return { failureCode: null, draft: null };
  forgetWrite(brain, job.id);
  const value = mockWrite(db, job.businessId, write.fieldKey, write.instruction);
  if (value === null) return { failureCode: null, draft: null };
  const draftId = setFieldDraft(
    brain,
    write.fieldKey,
    value as Parameters<typeof setFieldDraft>[2],
    write.instruction,
  );
  return { failureCode: null, draft: { fieldKey: write.fieldKey, draftId, value: value as never } };
});

// ---- Items -------------------------------------------------------------------------------------------

const ITEM_KINDS_BY_PATH = { services: 'service', offers: 'offer', audiences: 'audience' } as const;
type ItemPath = keyof typeof ITEM_KINDS_BY_PATH;

const ITEM_SCHEMAS = {
  service: {
    list: brainServiceListSchema,
    item: brainServiceSchema,
    create: createBrainServiceRequestSchema,
    update: updateBrainServiceRequestSchema,
    defaults: { description: null, price: null, priceNote: null },
  },
  offer: {
    list: brainOfferListSchema,
    item: brainOfferSchema,
    create: createBrainOfferRequestSchema,
    update: updateBrainOfferRequestSchema,
    defaults: { description: null, startsOn: null, endsOn: null },
  },
  audience: {
    list: brainAudienceListSchema,
    item: brainAudienceSchema,
    create: createBrainAudienceRequestSchema,
    update: updateBrainAudienceRequestSchema,
    defaults: { description: null },
  },
} as const;

function findItem(db: MockDb, businessId: string, kind: BrainItemKind, id: string): MockBrainItem {
  const item = getMockBrainData(db).items.find(
    (i) => i.id === id && i.businessId === businessId && i.kind === kind,
  );
  if (item === undefined) throw notFound('Item not found.');
  return item;
}

function itemHandlers(path: ItemPath) {
  const kind = ITEM_KINDS_BY_PATH[path];
  const schemas = ITEM_SCHEMAS[kind];
  return [
    http.get(`${BRAIN}/${path}`, ({ request, params }) =>
      handle(async () => {
        await delay();
        const { db, business } = brainContext(request, String(params.businessId));
        const query = parseInput(listBrainItemsQuerySchema, queryOf(request));
        // Oldest first: UUID v7 IDs sort by creation time.
        const all = activeItems(db, business.id)
          .filter((i) => i.kind === kind && (query.status ? i.status === query.status : true))
          .sort((a, b) =>
            a.createdAt === b.createdAt
              ? a.id.localeCompare(b.id)
              : a.createdAt.localeCompare(b.createdAt),
          );
        const start = query.cursor ? all.findIndex((i) => i.id === query.cursor) + 1 : 0;
        const page = all.slice(start, start + query.limit);
        const more = start + page.length < all.length;
        return ok(schemas.list as typeof brainServiceListSchema, {
          data: page.map(toItem) as never,
          nextCursor: more ? (page.at(-1)?.id ?? null) : null,
        });
      }),
    ),

    http.post(`${BRAIN}/${path}`, ({ request, params }) =>
      handle(async () => {
        await delay();
        const { db, auth, business, role, brain } = brainContext(
          request,
          String(params.businessId),
        );
        requirePermission(role, 'drafts.write');
        const body = parseInput(
          schemas.create as typeof createBrainServiceRequestSchema,
          await readBody(request),
        );
        return idempotent(request, auth, db, () => {
          const count = activeItems(db, business.id).filter((i) => i.kind === kind).length;
          if (count >= ITEM_LIMITS[kind]) {
            throw new MockApiError(
              409,
              'CONFLICT',
              `A business can have ${String(ITEM_LIMITS[kind])} at most.`,
              { reason: 'limit_reached', limit: ITEM_LIMITS[kind] },
            );
          }
          const now = new Date().toISOString();
          const record = {
            ...schemas.defaults,
            ...body,
            kind,
            id: uuidv7(),
            businessId: business.id,
            status: 'accepted',
            source: 'person',
            createdAt: now,
            updatedAt: now,
            updatedBy: actorFor(db, auth.userId),
            deletedAt: null,
          } as MockBrainItem;
          getMockBrainData(db).items.push(record);
          brain.updatedAt = now;
          saveMockDb();
          return ok(brainItemSchema, toItem(record), 201);
        });
      }),
    ),

    http.patch(`${BRAIN}/${path}/:itemId`, ({ request, params }) =>
      handle(async () => {
        await delay();
        const { db, auth, business, role } = brainContext(request, String(params.businessId));
        const record = findItem(db, business.id, kind, String(params.itemId));
        if (record.deletedAt) throw notFound('Item not found.');
        requirePermission(role, 'drafts.write');
        const body = parseInput(
          schemas.update as typeof updateBrainServiceRequestSchema,
          await readBody(request),
        );
        if (kind === 'offer') {
          // The dates are checked together with the stored ones.
          const merged = { ...(record as Record<string, unknown>), ...body } as {
            startsOn: string | null;
            endsOn: string | null;
          };
          if (merged.startsOn && merged.endsOn && merged.startsOn > merged.endsOn) {
            throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
              issues: [
                { path: 'endsOn', code: 'custom', message: 'The offer ends before it starts' },
              ],
            });
          }
        }
        Object.assign(record, body, {
          // A hand edit of a draft item accepts it (D17).
          status: 'accepted',
          source: 'person',
          updatedAt: new Date().toISOString(),
          updatedBy: actorFor(db, auth.userId),
        });
        saveMockDb();
        return ok(brainItemSchema, toItem(record));
      }),
    ),

    http.delete(`${BRAIN}/${path}/:itemId`, ({ request, params }) =>
      handle(async () => {
        await delay();
        const { db, business, role } = brainContext(request, String(params.businessId));
        const record = findItem(db, business.id, kind, String(params.itemId));
        if (record.deletedAt) throw notFound('Item not found.');
        requirePermission(role, 'drafts.write');
        record.deletedAt = new Date().toISOString();
        saveMockDb();
        return noContent();
      }),
    ),

    http.post(`${BRAIN}/${path}/:itemId/restore`, ({ request, params }) =>
      handle(async () => {
        await delay();
        const { db, business, role } = brainContext(request, String(params.businessId));
        const record = findItem(db, business.id, kind, String(params.itemId));
        requirePermission(role, 'drafts.write');
        if (record.deletedAt) {
          if (Date.now() - Date.parse(record.deletedAt) > RESTORE_WINDOW_MS) {
            throw conflict('restore_window_passed', 'The 30-day undo window has passed.');
          }
          record.deletedAt = null;
          saveMockDb();
        }
        return ok(brainItemSchema, toItem(record));
      }),
    ),
  ];
}

// ---- Handlers ----------------------------------------------------------------------------------------

export const brainHandlers = [
  ...storageHandlers,

  http.get(BRAIN, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, brain } = brainContext(request, String(params.businessId));
      settleWrites(db, brain);
      return ok(brainSchema, toBrain(db, brain));
    }),
  ),

  http.patch(BRAIN, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, role, brain } = brainContext(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(updateBrainRequestSchema, await readBody(request));
      const actor = actorFor(db, auth.userId);
      for (const [key, value] of Object.entries(body.fields)) {
        if (value === undefined) continue;
        setFieldValue(brain, key as BrainFieldKey, value, 'person', actor);
      }
      saveMockDb();
      return ok(brainSchema, toBrain(db, brain));
    }),
  ),

  http.get(`${BRAIN}/completeness`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { brain } = brainContext(request, String(params.businessId));
      return ok(brainCompletenessSchema, completenessOf(brain));
    }),
  ),

  ...(['accept', 'reject'] as const).map((decision) =>
    http.post(`${BRAIN}/drafts/${decision}`, ({ request, params }) =>
      handle(async () => {
        await delay();
        const { db, auth, business, role, brain } = brainContext(
          request,
          String(params.businessId),
        );
        requirePermission(role, 'drafts.write');
        const body = parseInput(brainDraftDecisionRequestSchema, await readBody(request));
        return idempotent(request, auth, db, () => {
          const items = activeItems(db, business.id);
          const all = 'all' in body;
          const fieldDraftIds = all
            ? BRAIN_FIELD_KEYS.flatMap((key) => fieldOf(brain, key).draft?.id ?? [])
            : (body.fieldDrafts ?? []);
          const itemIds = all
            ? items.filter((i) => i.status === 'draft').map((i) => i.id)
            : (body.items ?? []);

          // Check every ID first: nothing changes if one is unknown or replaced.
          const decided = new Set(decision === 'accept' ? ['accepted'] : ['rejected']);
          const fieldTargets = fieldDraftIds.flatMap((id) => {
            const log = brain.draftLog[id];
            if (log === undefined) throw notFound('Draft not found.');
            if (decided.has(log.status)) return []; // Decided the same way already: nothing to do.
            if (log.status !== 'pending') {
              throw conflict('draft_superseded', 'This draft was replaced or already decided.');
            }
            return [{ id, key: log.fieldKey }];
          });
          const itemTargets = itemIds.flatMap((id) => {
            const item = items.find((i) => i.id === id);
            if (item === undefined) {
              // A rejected draft item is removed; rejecting it again changes nothing.
              const gone = getMockBrainData(db).items.find(
                (i) => i.id === id && i.businessId === business.id,
              );
              if (gone && decision === 'reject') return [];
              throw notFound('Item not found.');
            }
            if (item.status === 'accepted') {
              if (decision === 'accept') return [];
              throw conflict('draft_superseded', 'This item was already accepted.');
            }
            return [item];
          });

          const actor = actorFor(db, auth.userId);
          const now = new Date().toISOString();
          for (const target of fieldTargets) {
            const record = fieldOf(brain, target.key);
            const draft = record.draft;
            if (draft === null) continue;
            brain.draftLog[target.id] = {
              fieldKey: target.key,
              status: decision === 'accept' ? 'accepted' : 'rejected',
            };
            if (decision === 'accept') {
              brain.fields[target.key] = {
                value: draft.value,
                source: 'ai',
                updatedAt: now,
                updatedBy: actor,
                draft: null,
              };
            } else {
              record.draft = null;
            }
          }
          for (const item of itemTargets) {
            if (decision === 'accept') {
              Object.assign(item, { status: 'accepted', updatedAt: now, updatedBy: actor });
            } else {
              item.deletedAt = now;
            }
          }
          if (fieldTargets.length + itemTargets.length > 0) brain.updatedAt = now;
          saveMockDb();
          return ok(brainDraftDecisionResultSchema, {
            decidedCount: fieldTargets.length + itemTargets.length,
            brain: toBrain(db, brain),
            acceptedItems: decision === 'accept' ? itemTargets.map(toItem) : [],
            rejectedItemIds: decision === 'reject' ? itemTargets.map((i) => i.id) : [],
          });
        });
      }),
    ),
  ),

  http.post(`${BRAIN}/fields/:fieldKey/write`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role, brain } = brainContext(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const key = parseInput(brainFieldKeySchema, params.fieldKey);
      const body = parseInput(brainWriteRequestSchema, (await readBody(request)) ?? {});
      if (!brainFieldDefinition(key).aiWritable) {
        throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
          issues: [
            {
              path: 'fieldKey',
              code: 'custom',
              message: 'Write with AI is not offered on this field',
            },
          ],
        });
      }
      return idempotent(request, auth, db, () => {
        settleWrites(db, brain);
        const running = Object.entries(brain.writes).find(([, write]) => write.fieldKey === key);
        if (running) {
          throw new MockApiError(409, 'CONFLICT', 'The AI is already writing this field.', {
            reason: 'ai_write_in_progress',
            jobId: running[0],
          });
        }
        admit(getMockAi(db), business, auth.userId, BRAIN_WRITE_TASK, body.confirmed === true);
        const job = addMockAiJob(db, {
          businessId: business.id,
          userId: auth.userId,
          name: BRAIN_WRITE_TASK,
        });
        brain.writes[job.id] = { fieldKey: key, instruction: body.instruction ?? null };
        saveMockDb();
        return ok(brainWriteResponseSchema, { jobId: job.id }, 202);
      });
    }),
  ),

  ...itemHandlers('services'),
  ...itemHandlers('offers'),
  ...itemHandlers('audiences'),
  ...brochureHandlers,
];

/** For tests and other groups: whether a field has an accepted value now. */
export function mockFieldFilled(businessId: string, key: BrainFieldKey): boolean {
  const db = getMockDb();
  return hasAcceptedValue(getMockBrain(db, businessId), key);
}
