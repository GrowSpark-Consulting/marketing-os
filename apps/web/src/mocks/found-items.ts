/**
 * Found items for the confirm card (contracts shared/brain-sources.ts, D17): what a brochure or the
 * website scan "found", built against the business's Brain, and confirming them. Shared by the
 * brochure (brain group) and website scan (onboarding group) mocks.
 *
 * Rules as the contract states them: nothing is saved before confirm; the default tick is true only
 * for a high-confidence item whose field is empty; an edited value must match the target's schema
 * (errors at ['items', index, 'value', …]); fields are saved as accepted with `source: ai`, items
 * are created accepted.
 */
import {
  FOUND_ITEM_GROUPS,
  ITEM_LIMITS,
  confirmFoundItemsRequestSchema,
  foundItemValueSchema,
  foundItemsSchema,
  type FoundItem,
  type FoundItemGroupId,
  type FoundItemTarget,
  type FoundItems,
} from '@marketing-os/contracts';
import {
  activeItems,
  fieldOf,
  getMockBrainData,
  hasAcceptedValue,
  setFieldValue,
  type MockActor,
  type MockBrain,
  type MockBrainItem,
} from './brain-state';
import { uuidv7, type MockDb } from './db';
import { MockApiError, parseInput, validationError } from './respond';

type JsonValue = FoundItem['value'];

export type MockFoundSpec = {
  group: FoundItemGroupId;
  target: FoundItemTarget;
  label: string;
  value: JsonValue;
  confidence: 'high' | 'low';
};

type Source = FoundItem['source'];

/** Items with the field's accepted value and the default tick, as the API builds them. */
export function buildFoundItems(
  brain: MockBrain,
  specs: readonly MockFoundSpec[],
  source: Source,
): FoundItem[] {
  return specs.map((spec) => {
    const filled = spec.target.type === 'field' && hasAcceptedValue(brain, spec.target.key);
    const currentValue =
      spec.target.type === 'field' && filled ? fieldOf(brain, spec.target.key).value : null;
    // Values come from the contract's own schema, so a spec that does not match fails loudly.
    foundItemValueSchema(spec.target).parse(spec.value);
    return {
      id: uuidv7(),
      group: spec.group,
      target: spec.target,
      label: spec.label,
      value: spec.value,
      confidence: spec.confidence,
      source,
      currentValue,
      selected: spec.confidence === 'high' && !filled,
    };
  });
}

/** The card: groups in FOUND_ITEM_GROUPS order, empty groups left out. */
export function toFoundItems(
  items: readonly FoundItem[],
  confirmedAt: string | null,
  confirmedBy: MockActor | null,
): FoundItems {
  return foundItemsSchema.parse({
    groups: FOUND_ITEM_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      items: items.filter((item) => item.group === group.id),
    })).filter((group) => group.items.length > 0),
    confirmedAt,
    confirmedBy,
  });
}

/**
 * Saves the ticked items (with edits) into the Brain. Validates everything before saving anything.
 * The caller checks state (ready, not confirmed) and idempotency.
 */
export function confirmFound(
  db: MockDb,
  brain: MockBrain,
  found: readonly FoundItem[],
  rawBody: unknown,
  actor: MockActor,
): { savedFields: number; savedItems: number } {
  const body = parseInput(confirmFoundItemsRequestSchema, rawBody);
  const chosen = body.items.map((entry, index) => {
    const item = found.find((candidate) => candidate.id === entry.id);
    if (item === undefined) {
      throw validationError([
        {
          path: ['items', index, 'id'],
          code: 'unknown_item',
          message: 'This item is not on the card.',
        },
      ]);
    }
    const value = entry.value === undefined ? item.value : entry.value;
    const checked = foundItemValueSchema(item.target).safeParse(value);
    if (!checked.success) {
      throw validationError(
        checked.error.issues.map((issue) => ({
          path: ['items', index, 'value', ...issue.path],
          code: issue.code,
          message: issue.message,
        })),
      );
    }
    return { item, value: checked.data as JsonValue };
  });

  const newItems = chosen.filter((c) => c.item.target.type === 'item');
  for (const kind of ['service', 'offer', 'audience'] as const) {
    const adding = newItems.filter(
      (c) => c.item.target.type === 'item' && c.item.target.kind === kind,
    );
    const existing = activeItems(db, brain.businessId).filter((i) => i.kind === kind).length;
    if (adding.length > 0 && existing + adding.length > ITEM_LIMITS[kind]) {
      throw new MockApiError(409, 'CONFLICT', 'The most items are already in the Brain.', {
        reason: 'limit_reached',
      });
    }
  }

  let savedFields = 0;
  let savedItems = 0;
  const now = new Date().toISOString();
  for (const { item, value } of chosen) {
    if (item.target.type === 'field') {
      setFieldValue(brain, item.target.key, value, 'ai', actor);
      savedFields += 1;
    } else {
      getMockBrainData(db).items.push({
        ...(value as Record<string, unknown>),
        ...defaultsFor(item.target.kind, value as Record<string, unknown>),
        kind: item.target.kind,
        id: uuidv7(),
        businessId: brain.businessId,
        status: 'accepted',
        source: 'ai',
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
        deletedAt: null,
      } as MockBrainItem);
      savedItems += 1;
    }
  }
  if (savedItems > 0) brain.updatedAt = now;
  return { savedFields, savedItems };
}

/** Optional create-body fields as the stored item has them (null when not sent). */
function defaultsFor(
  kind: 'service' | 'offer' | 'audience',
  value: Record<string, unknown>,
): Record<string, unknown> {
  const orNull = (key: string) => (value[key] === undefined ? null : value[key]);
  if (kind === 'service') {
    return {
      description: orNull('description'),
      price: orNull('price'),
      priceNote: orNull('priceNote'),
    };
  }
  if (kind === 'offer') {
    return {
      description: orNull('description'),
      startsOn: orNull('startsOn'),
      endsOn: orNull('endsOn'),
    };
  }
  return { description: orNull('description') };
}
