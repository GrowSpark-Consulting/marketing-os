/**
 * Maps the Brain contract (packages/contracts shared/brain.ts and brain-sources.ts, D17) to the
 * editor's view model and back. Everything the editor shows comes from the contract's data:
 * sections (BRAIN_SECTIONS), fields and their types, labels, limits and choices (BRAIN_FIELDS,
 * CHOICE_LISTS). Values are checked with the field's own schema (BRAIN_FIELD_VALUE_SCHEMAS) before
 * they are sent, and the API checks them again.
 */
import {
  BRAIN_FIELD_VALUE_SCHEMAS,
  BRAIN_FIELDS,
  BRAIN_SECTIONS,
  CHOICE_LISTS,
  brainFieldDefinition,
  foundItemValueSchema,
  type Brain,
  type BrainAudience,
  type BrainFieldDefinition,
  type BrainFieldKey,
  type BrainOffer,
  type BrainService,
  type ConfirmFoundItemsRequest,
  type FoundItem,
  type FoundItems,
} from '@marketing-os/contracts';
import { formatBrainValue } from './brain-field-input';
import {
  isBlankValue,
  type BrainEditorModel,
  type BrainField,
  type BrainItem,
  type BrainItemKind,
  type BrainItemValue,
  type BrainValue,
} from './brain-model';
import type { ConfirmedFoundItem, FoundItemGroup } from './found-items-card';

export type BrainItems = {
  service: readonly BrainService[];
  offer: readonly BrainOffer[];
  audience: readonly BrainAudience[];
};

type SchemaIssue = { code: string; path: readonly PropertyKey[]; message: string };
type ValueSchema = {
  safeParse(
    value: unknown,
  ): { success: true; data: unknown } | { success: false; error: { issues: SchemaIssue[] } };
};

function schemaOf(key: BrainFieldKey): ValueSchema {
  return BRAIN_FIELD_VALUE_SCHEMAS[key];
}

// ---- Values: contract → view model, and edits → contract --------------------------------------

/** A stored value as the view model holds it (the contract's JSON is already one of these). */
function toViewValue(value: unknown): BrainValue | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'object' && 'days' in value) return value as BrainValue;
  return null;
}

/**
 * The value to send for a field: clean-up the user cannot see (phone separators, colour case),
 * and null for an empty edit (which clears the field).
 */
export function toFieldPatchValue(definition: BrainFieldDefinition, value: BrainValue): unknown {
  if (isBlankValue(value)) return null;
  if (definition.type === 'phone' && typeof value === 'string') {
    return value.replace(/[\s().-]/g, '');
  }
  if (definition.type === 'colors' && Array.isArray(value)) {
    return (value as readonly string[]).map((colour) => colour.toLowerCase());
  }
  return value;
}

/** A sentence for the first problem with `value`, or null when the field accepts it. */
export function checkFieldValue(
  definition: BrainFieldDefinition,
  value: BrainValue,
): string | null {
  const patch = toFieldPatchValue(definition, value);
  if (patch === null) return null;
  const result = schemaOf(definition.key).safeParse(patch);
  if (result.success) return null;
  return describeIssue(definition, result.error.issues[0]);
}

function describeIssue(definition: BrainFieldDefinition, issue: SchemaIssue | undefined): string {
  const listKinds = ['list', 'colors', 'multiChoice'];
  const inList = listKinds.includes(definition.type) && (issue?.path.length ?? 0) > 0;
  switch (definition.type) {
    case 'url':
      return 'Enter a full web address, for example https://example.in.';
    case 'phone':
      return 'Enter the number with its country code, for example +91 98765 43210.';
    case 'email':
      return 'Enter an email address, for example name@example.in.';
    case 'colors':
      if (issue?.code === 'too_big') return `Use at most ${String(definition.maxItems)} colours.`;
      return 'Write each colour as # and six letters or digits, for example #1f6feb.';
    case 'openingHours':
      return 'Give each open day an opening and a closing time, and leave closed days empty.';
    case 'choice':
      return 'Choose one of the options.';
    default:
      break;
  }
  if (issue?.code === 'too_big') {
    if (inList && definition.maxLength !== undefined) {
      return `Keep each entry under ${String(definition.maxLength)} characters.`;
    }
    if (listKinds.includes(definition.type) && definition.maxItems !== undefined) {
      return `Use at most ${String(definition.maxItems)} entries.`;
    }
    if (definition.maxLength !== undefined) {
      return `Keep it under ${String(definition.maxLength)} characters.`;
    }
  }
  return `Check ${definition.label.toLowerCase()} and try again.`;
}

// ---- The editor model --------------------------------------------------------------------------

function toField(brain: Brain, definition: BrainFieldDefinition): BrainField {
  const state = brain.fields[definition.key];
  return {
    key: definition.key,
    label: definition.label,
    kind: definition.type,
    required: definition.required,
    readOnly: definition.readOnly,
    aiWritable: definition.aiWritable,
    ...(definition.choices ? { options: CHOICE_LISTS[definition.choices] } : {}),
    ...(definition.maxItems !== undefined ? { maxItems: definition.maxItems } : {}),
    ...(definition.maxLength !== undefined ? { maxLength: definition.maxLength } : {}),
    validate: (value) => checkFieldValue(definition, value),
    accepted: toViewValue(state.value),
    draft: state.draft ? toViewValue(state.draft.value) : null,
  };
}

function toServiceItem(service: BrainService): BrainItem {
  return {
    id: service.id,
    status: service.status,
    title: service.name,
    description: service.description,
    price: service.price,
    priceNote: service.priceNote,
  };
}

function toOfferItem(offer: BrainOffer): BrainItem {
  return {
    id: offer.id,
    status: offer.status,
    title: offer.title,
    description: offer.description,
    startsOn: offer.startsOn,
    endsOn: offer.endsOn,
  };
}

function toAudienceItem(audience: BrainAudience): BrainItem {
  return {
    id: audience.id,
    status: audience.status,
    title: audience.name,
    description: audience.description,
  };
}

/** The editor's model: every section and field in the contract's order, and the items. */
export function toBrainEditorModel(brain: Brain, items: BrainItems): BrainEditorModel {
  return {
    sections: BRAIN_SECTIONS.map((section) => ({
      id: section.id,
      title: section.label,
      fields: BRAIN_FIELDS.filter((field) => field.section === section.id).map((definition) =>
        toField(brain, definition),
      ),
    })),
    items: {
      service: items.service.map(toServiceItem),
      offer: items.offer.map(toOfferItem),
      audience: items.audience.map(toAudienceItem),
    },
  };
}

/** The pending draft's ID of a field (decisions are made by ID, D17); null when there is none. */
export function fieldDraftId(brain: Brain, key: string): string | null {
  if (!isBrainFieldKey(key)) return null;
  return brain.fields[key].draft?.id ?? null;
}

export function isBrainFieldKey(key: string): key is BrainFieldKey {
  return key in BRAIN_FIELD_VALUE_SCHEMAS;
}

/** The create or update body for an item from the editor's form. */
export function toItemBody(kind: BrainItemKind, value: BrainItemValue) {
  if (kind === 'service') {
    return {
      name: value.title,
      description: value.description,
      price: value.price ?? null,
      priceNote: value.priceNote ?? null,
    };
  }
  if (kind === 'offer') {
    return {
      title: value.title,
      description: value.description,
      startsOn: value.startsOn ?? null,
      endsOn: value.endsOn ?? null,
    };
  }
  return { name: value.title, description: value.description };
}

// ---- Found items (the confirm card) -------------------------------------------------------------

const EDITABLE_TYPES = new Set(['text', 'longText', 'url', 'phone', 'email', 'list']);

function definitionOf(item: FoundItem): BrainFieldDefinition | null {
  return item.target.type === 'field' ? brainFieldDefinition(item.target.key) : null;
}

const ITEM_LABELS: Record<BrainItemKind, string> = {
  service: 'service',
  offer: 'offer',
  audience: 'audience',
};

function foundText(item: FoundItem, value: unknown): string {
  const definition = definitionOf(item);
  if (definition) {
    const view = toViewValue(value);
    if (view === null) return '';
    if (definition.type === 'list' && Array.isArray(view)) return view.join('\n');
    return formatBrainValue(
      {
        key: definition.key,
        label: definition.label,
        kind: definition.type,
        required: false,
        ...(definition.choices ? { options: CHOICE_LISTS[definition.choices] } : {}),
        accepted: null,
        draft: null,
      },
      view,
    );
  }
  // A new service, offer or audience: its name and description.
  const body = (value ?? {}) as Record<string, unknown>;
  const name =
    typeof body.name === 'string' ? body.name : typeof body.title === 'string' ? body.title : '';
  const parts = [name, typeof body.description === 'string' ? body.description : null];
  if (typeof body.priceNote === 'string') parts.push(body.priceNote);
  return parts.filter((part) => part !== null && part !== '').join(' · ');
}

/** The card's groups: text and list values are editable, the rest is tick-only. */
export function toFoundItemGroups(found: FoundItems): FoundItemGroup[] {
  return found.groups.map((group) => ({
    id: group.id,
    title: group.label,
    items: group.items.map((item) => {
      const definition = definitionOf(item);
      const editable = definition !== null && EDITABLE_TYPES.has(definition.type);
      return {
        id: item.id,
        label: item.target.type === 'item' ? `New ${ITEM_LABELS[item.target.kind]}` : item.label,
        value: foundText(item, item.value),
        confidence: item.confidence,
        multiline: definition?.type === 'longText' || definition?.type === 'list',
        editable,
        ...(item.currentValue !== null ? { accepted: foundText(item, item.currentValue) } : {}),
      };
    }),
  }));
}

/**
 * The confirm body: ticked items, with `value` only when edited, in the target's shape. Throws
 * a sentence for the user when an edit does not fit (the API checks again).
 */
export function toConfirmBody(
  found: FoundItems,
  confirmed: readonly ConfirmedFoundItem[],
): { items: ConfirmFoundItemsRequest['items']; problem: string | null } {
  const all = found.groups.flatMap((group) => group.items);
  const items: ConfirmFoundItemsRequest['items'] = [];
  for (const entry of confirmed) {
    const item = all.find((candidate) => candidate.id === entry.id);
    if (item === undefined) continue;
    if (!entry.edited) {
      items.push({ id: item.id });
      continue;
    }
    const definition = definitionOf(item);
    if (definition === null) {
      items.push({ id: item.id });
      continue;
    }
    const view: BrainValue =
      definition.type === 'list'
        ? entry.value
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line !== '')
        : entry.value.trim();
    const value = toFieldPatchValue(definition, view);
    const checked = (foundItemValueSchema(item.target) as unknown as ValueSchema).safeParse(value);
    if (!checked.success) {
      return {
        items: [],
        problem: `${item.label}: ${describeIssue(definition, checked.error.issues[0])}`,
      };
    }
    // The schema accepted it, so it is the target's JSON value.
    items.push({ id: item.id, value: checked.data as FoundItem['value'] });
  }
  return { items, problem: null };
}
