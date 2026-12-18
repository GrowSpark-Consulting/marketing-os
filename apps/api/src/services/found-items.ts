/**
 * The found-items card and its confirm (Week 2 plan day 9; contracts shared/brain-sources.ts; D17).
 * Shared by brochures (day 9) and the website scan's onboarding routes (day 10).
 *
 * The worker only writes brain_found_items. What the card shows is worked out here, against the
 * Brain at the moment it is read:
 * - `currentValue`: the field's accepted value now (null for items and empty fields).
 * - `selected`: true only for a high-confidence item whose field is empty (D17).
 * - A stored value that no longer fits its target (a field's shape changed) is left off the card.
 *
 * Confirm saves the ticked items (with the user's edit when sent) as accepted values, `source: ai`:
 * a field item into that field (its pending draft is superseded), an item into a new accepted
 * service, offer or audience within ITEM_LIMITS. Everything else is dropped. The caller runs it in
 * a serializable transaction and records the confirmation.
 */
import {
  BRAIN_FIELD_VALUE_SCHEMAS,
  FOUND_ITEM_GROUPS,
  foundItemTargetSchema,
  foundItemValueSchema,
  ITEM_LIMITS,
  type BrainFieldKey,
  type BrainItemKind,
  type ConfirmFoundItemsRequest,
  type FoundItem,
  type FoundItemGroupId,
  type FoundItems,
  type FoundItemTarget,
} from '@marketing-os/contracts';
import { readStoredBrainFields, ValidationError } from '@marketing-os/core';
import type { BrainFoundItem, TenantTransaction } from '@marketing-os/db';
import { memberNames } from '../routes/activity.js';
import { countItems, createConfirmedItem, limitReached } from '../routes/brain-items.js';
import { ensureBrain, fieldsJson, storedField, type BrainDb } from './brain.js';

export type FoundParent = { scanId: string } | { brochureId: string };

/** Where the card says an item came from. */
export type FoundSourceOf = (row: BrainFoundItem) => FoundItem['source'];

function whereParent(parent: FoundParent) {
  return 'scanId' in parent ? { scanId: parent.scanId } : { brochureId: parent.brochureId };
}

function targetOf(row: BrainFoundItem): FoundItemTarget | null {
  const parsed = foundItemTargetSchema.safeParse(
    row.targetType === 'field'
      ? { type: 'field', key: row.targetKey }
      : { type: 'item', kind: row.targetKey },
  );
  return parsed.success ? parsed.data : null;
}

/** How many items the card would show (brochure `foundCount`). */
export function countFoundItems(db: BrainDb, parent: FoundParent): Promise<number> {
  return db.brainFoundItem.count({ where: whereParent(parent) });
}

export async function buildFoundItems(
  db: BrainDb,
  parent: FoundParent,
  options: {
    sourceOf: FoundSourceOf;
    confirmedAt: Date | null;
    confirmedByUserId: string | null;
  },
): Promise<FoundItems> {
  const rows = await db.brainFoundItem.findMany({
    where: whereParent(parent),
    orderBy: { position: 'asc' },
  });
  const accepted = readStoredBrainFields((await ensureBrain(db)).fields);

  const byGroup = new Map<FoundItemGroupId, FoundItem[]>();
  for (const row of rows) {
    const target = targetOf(row);
    if (target === null || !foundItemValueSchema(target).safeParse(row.value).success) continue;
    const currentValue =
      target.type === 'field'
        ? ((accepted[target.key]?.value ?? null) as FoundItem['value'])
        : null;
    const group = row.groupId as FoundItemGroupId;
    const items = byGroup.get(group) ?? [];
    items.push({
      id: row.id,
      group,
      target,
      label: row.label,
      value: row.value as FoundItem['value'],
      confidence: row.confidence,
      source: options.sourceOf(row),
      currentValue,
      selected: row.confidence === 'high' && currentValue === null,
    });
    byGroup.set(group, items);
  }

  const groups = FOUND_ITEM_GROUPS.flatMap((group) => {
    const items = byGroup.get(group.id);
    return items === undefined ? [] : [{ id: group.id, label: group.label, items }];
  });

  let confirmedBy: FoundItems['confirmedBy'] = null;
  if (options.confirmedAt !== null) {
    const userId = options.confirmedByUserId;
    const names = await memberNames(userId === null ? [] : [userId]);
    confirmedBy = {
      type: 'user',
      userId,
      name: userId === null ? null : (names.get(userId) ?? null),
    };
  }
  return {
    groups,
    confirmedAt: options.confirmedAt?.toISOString() ?? null,
    confirmedBy,
  };
}

interface Issue {
  path: string;
  code: string;
  message: string;
}

function invalid(issues: Issue[]): ValidationError {
  return new ValidationError('The request is invalid.', { details: { issues } });
}

/**
 * Saves the ticked items. Unknown IDs, two values for one field, and values that do not fit their
 * target are a 400 naming `items.{index}…`; too many services, offers or audiences is 409
 * `limit_reached`. Nothing is saved unless everything is valid.
 */
export async function confirmFoundItems(
  tx: TenantTransaction,
  parent: FoundParent,
  body: ConfirmFoundItemsRequest,
  now: Date,
): Promise<{ savedFields: number; savedItems: number }> {
  const rows = await tx.brainFoundItem.findMany({ where: whereParent(parent) });
  const byId = new Map(rows.map((row) => [row.id, row]));

  const issues: Issue[] = [];
  const fields = new Map<BrainFieldKey, unknown>();
  const items: { kind: BrainItemKind; value: unknown }[] = [];
  body.items.forEach((sent, index) => {
    const row = byId.get(sent.id);
    const target = row === undefined ? null : targetOf(row);
    if (row === undefined || target === null) {
      issues.push({
        path: `items.${String(index)}.id`,
        code: 'unknown_item',
        message: 'Unknown item',
      });
      return;
    }
    const parsed = foundItemValueSchema(target).safeParse(sent.value ?? row.value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        issues.push({
          path: ['items', index, 'value', ...issue.path].map(String).join('.'),
          code: issue.code,
          message: issue.message,
        });
      }
      return;
    }
    if (target.type === 'item') {
      items.push({ kind: target.kind, value: parsed.data });
      return;
    }
    if (fields.has(target.key)) {
      issues.push({
        path: `items.${String(index)}.id`,
        code: 'field_repeated',
        message: 'Only one value can be saved for each field',
      });
      return;
    }
    fields.set(target.key, parsed.data);
  });
  if (issues.length > 0) throw invalid(issues);

  for (const kind of new Set(items.map((item) => item.kind))) {
    const adding = items.filter((item) => item.kind === kind).length;
    if ((await countItems(tx, kind)) + adding > ITEM_LIMITS[kind]) throw limitReached(kind);
  }

  if (fields.size > 0) {
    const brain = await ensureBrain(tx);
    const stored = readStoredBrainFields(brain.fields);
    for (const [key, value] of fields) {
      // Validated above with BRAIN_FIELD_VALUE_SCHEMAS[key] (through foundItemValueSchema).
      if (key in BRAIN_FIELD_VALUE_SCHEMAS) stored[key] = storedField(value, 'ai', now);
    }
    await tx.businessBrain.update({
      where: { id: brain.id },
      data: { fields: fieldsJson(stored) },
    });
    await tx.brainDraft.updateMany({
      where: { status: 'pending', fieldKey: { in: [...fields.keys()] } },
      data: { status: 'superseded', decidedAt: now },
    });
  }
  for (const item of items) await createConfirmedItem(tx, item.kind, item.value);
  return { savedFields: fields.size, savedItems: items.length };
}
