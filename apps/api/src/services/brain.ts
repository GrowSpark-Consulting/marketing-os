/**
 * Business Brain helpers for the routes (Week 2 plan day 8; contracts shared/brain.ts; D17): the
 * stored field format (packages/core brain-fields.ts), building the Brain response, completeness,
 * and mapping services, offers and audiences to their response shapes.
 *
 * Everything reads and writes through the tenant client of the current context (`ctx.db` or a
 * transaction of it), so another business's Brain is never reachable.
 */
import {
  BRAIN_FIELD_KEYS,
  BRAIN_FIELD_VALUE_SCHEMAS,
  BRAIN_FIELDS,
  BRAIN_SCHEMA_VERSION,
  type Brain,
  type BrainAudience as BrainAudienceResponse,
  type BrainCompleteness,
  type BrainFieldKey,
  type BrainOffer as BrainOfferResponse,
  type BrainService as BrainServiceResponse,
} from '@marketing-os/contracts';
import {
  getContext,
  readStoredBrainFields,
  type StoredBrainField,
  type StoredBrainFields,
} from '@marketing-os/core';
import type {
  BrainAudience,
  BrainOffer,
  BrainService,
  BusinessBrain,
  TenantClient,
  TenantTransaction,
} from '@marketing-os/db';
import { memberNames } from '../routes/activity.js';

/** The tenant client or one of its transactions. */
export type BrainDb = TenantClient | TenantTransaction;

/** Restore is possible this long after a delete (CLAUDE.md rule 19; contracts brain.ts). */
export const RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

type BrainFieldsJson = NonNullable<
  Parameters<TenantTransaction['businessBrain']['update']>[0]['data']['fields']
>;

/** The stored fields as the JSON column takes them (values were validated by their schemas). */
export function fieldsJson(fields: StoredBrainFields): BrainFieldsJson {
  return fields as BrainFieldsJson;
}

/**
 * The business's Brain row; created on first use for a business made before day 8 (new businesses
 * get it with the business, packages/db identity.ts). Outside a transaction, a concurrent first use
 * loses the unique race and reads the winner's row; inside a serializable transaction PostgreSQL
 * reports that race as a serialization failure and runSerializable runs the transaction again.
 */
export async function ensureBrain(db: BrainDb): Promise<BusinessBrain> {
  const found = await db.businessBrain.findFirst();
  if (found !== null) return found;
  const ctx = getContext();
  try {
    return await db.businessBrain.create({ data: { businessId: ctx.requireBusinessId() } });
  } catch (error) {
    if (db !== ctx.db) throw error;
    const again = await ctx.db.businessBrain.findFirst();
    if (again !== null) return again;
    throw error;
  }
}

/** The actor of the current request, as stored on a Brain value or item. */
export function currentActor(): { type: 'user' | 'ai' | 'system'; userId: string | null } {
  const ctx = getContext();
  return { type: ctx.actorType, userId: ctx.userId ?? null };
}

export function storedField(value: unknown, source: 'person' | 'ai', now: Date): StoredBrainField {
  const actor = currentActor();
  return {
    value,
    source,
    updatedAt: now.toISOString(),
    updatedByType: actor.type,
    updatedByUserId: actor.userId,
  };
}

function actorOf(
  type: 'user' | 'ai' | 'system',
  userId: string | null,
  names: Map<string, string>,
): { type: 'user' | 'ai' | 'system'; userId: string | null; name: string | null } {
  return { type, userId, name: userId === null ? null : (names.get(userId) ?? null) };
}

/** Pending field drafts whose value still fits the field (an old draft of a changed field is hidden). */
async function pendingFieldDrafts(db: BrainDb) {
  const rows = await db.brainDraft.findMany({
    where: { status: 'pending' },
    orderBy: { id: 'asc' },
  });
  const drafts = new Map<BrainFieldKey, (typeof rows)[number]>();
  for (const row of rows) {
    const key = row.fieldKey as BrainFieldKey;
    if (!(key in BRAIN_FIELD_VALUE_SCHEMAS)) continue;
    if (!BRAIN_FIELD_VALUE_SCHEMAS[key].safeParse(row.value).success) continue;
    drafts.set(key, row);
  }
  return drafts;
}

/** GET …/brain: every field with its accepted value and pending draft. */
export async function buildBrainResponse(db: BrainDb): Promise<Brain> {
  const brain = await ensureBrain(db);
  const stored = readStoredBrainFields(brain.fields);
  const drafts = await pendingFieldDrafts(db);
  const notDeletedDrafts = { status: 'draft', deletedAt: null } as const;
  const [services, offers, audiences] = await Promise.all([
    db.brainService.count({ where: notDeletedDrafts }),
    db.brainOffer.count({ where: notDeletedDrafts }),
    db.brainAudience.count({ where: notDeletedDrafts }),
  ]);
  const names = await memberNames(
    Object.values(stored).flatMap((field) =>
      field.updatedByUserId === null ? [] : [field.updatedByUserId],
    ),
  );

  const fields: Record<string, unknown> = {};
  for (const key of BRAIN_FIELD_KEYS) {
    const field = stored[key];
    const draft = drafts.get(key);
    fields[key] = {
      value: field?.value ?? null,
      source: field?.source ?? null,
      updatedAt: field?.updatedAt ?? null,
      updatedBy:
        field === undefined ? null : actorOf(field.updatedByType, field.updatedByUserId, names),
      draft:
        draft === undefined
          ? null
          : {
              id: draft.id,
              value: draft.value,
              instruction: draft.instruction,
              createdAt: draft.createdAt.toISOString(),
            },
    };
  }
  return {
    schemaVersion: BRAIN_SCHEMA_VERSION,
    fields: fields as Brain['fields'],
    pendingDraftCount: drafts.size + services + offers + audiences,
    updatedAt: brain.updatedAt.toISOString(),
  };
}

/** A field counts as done only with an accepted value; a draft alone is missing (D17). */
export function completenessOf(fields: StoredBrainFields): BrainCompleteness {
  const required = BRAIN_FIELDS.filter((field) => field.required);
  const recommended = BRAIN_FIELDS.filter((field) => field.recommended);
  const missing = (list: typeof required) =>
    list
      .filter((field) => fields[field.key] === undefined)
      .map((field) => ({ key: field.key, section: field.section }));
  const missingRequired = missing(required);
  const missingRecommended = missing(recommended);
  const total = required.length + recommended.length;
  const done = total - missingRequired.length - missingRecommended.length;
  return {
    requiredTotal: required.length,
    requiredDone: required.length - missingRequired.length,
    recommendedTotal: recommended.length,
    recommendedDone: recommended.length - missingRecommended.length,
    percent: total === 0 ? 100 : Math.floor((done * 100) / total),
    missingRequired,
    missingRecommended,
  };
}

// ---- Items -------------------------------------------------------------------------------------

/** `YYYY-MM-DD` ↔ a PostgreSQL date (stored at UTC midnight; it has no time zone). */
export function toDbDate(value: string | null): Date | null {
  return value === null ? null : new Date(`${value}T00:00:00.000Z`);
}
export function fromDbDate(value: Date | null): string | null {
  return value === null ? null : value.toISOString().slice(0, 10);
}

type ItemRow = BrainService | BrainOffer | BrainAudience;

/** Names of the users who last changed these items (as members of this business). */
export function itemNames(rows: readonly ItemRow[]): Promise<Map<string, string>> {
  return memberNames(
    rows.flatMap((row) => (row.updatedByUserId === null ? [] : [row.updatedByUserId])),
  );
}

function itemBase(row: ItemRow, names: Map<string, string>) {
  return {
    id: row.id,
    status: row.status,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: actorOf(row.updatedByType, row.updatedByUserId, names),
  };
}

export function toServiceResponse(
  row: BrainService,
  names: Map<string, string>,
): BrainServiceResponse {
  return {
    kind: 'service',
    ...itemBase(row, names),
    name: row.name,
    description: row.description,
    price:
      row.priceAmountMinor === null || row.priceCurrency === null
        ? null
        : { amountMinor: Number(row.priceAmountMinor), currency: row.priceCurrency },
    priceNote: row.priceNote,
  };
}

export function toOfferResponse(row: BrainOffer, names: Map<string, string>): BrainOfferResponse {
  return {
    kind: 'offer',
    ...itemBase(row, names),
    title: row.title,
    description: row.description,
    startsOn: fromDbDate(row.startsOn),
    endsOn: fromDbDate(row.endsOn),
  };
}

export function toAudienceResponse(
  row: BrainAudience,
  names: Map<string, string>,
): BrainAudienceResponse {
  return {
    kind: 'audience',
    ...itemBase(row, names),
    name: row.name,
    description: row.description,
  };
}
