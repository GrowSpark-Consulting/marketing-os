/**
 * The Brain editor's view model. This is a UI shape, NOT the API contract: Developer A owns the
 * Brain contract (packages/contracts/src/shared/, Week 2 Backend Plan day 8), which is not merged
 * yet (apps/web/docs/contract-requests/brain.md). When it lands, one adapter maps the official
 * response to these types, so the components below do not change with the wire format.
 *
 * Rules the model encodes (Week 2 plans, days 8–9):
 * - every field has an accepted value and, separately, an optional AI draft; the draft never
 *   replaces the accepted value until the user accepts it;
 * - services, offers and audiences are items marked draft or accepted;
 * - modules use accepted values only, so a field with only a draft still counts as missing.
 */
import { currencyDigits, parseMoneyInput, type Money } from '@/lib/format';

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Opening hours: one entry per weekday, times as HH:MM in the business timezone. */
export type OpeningHoursValue = {
  days: readonly { day: Weekday; closed: boolean; opens: string | null; closes: string | null }[];
  note: string | null;
};

/**
 * A field's value: text (text, long text, URL, phone, email, one choice), a list (list, colours,
 * several choices), yes/no (scanned website checks) or opening hours.
 */
export type BrainValue = string | readonly string[] | boolean | OpeningHoursValue;

/** The field types of the Brain contract (BRAIN_FIELD_TYPES). */
export type BrainFieldKind =
  | 'text'
  | 'longText'
  | 'list'
  | 'choice'
  | 'multiChoice'
  | 'url'
  | 'phone'
  | 'email'
  | 'openingHours'
  | 'colors'
  | 'boolean';

export type BrainChoice = { value: string; label: string };

export type BrainField = {
  key: string;
  label: string;
  kind: BrainFieldKind;
  required: boolean;
  /** Set by the scan, never by hand (for example the website platform). */
  readOnly?: boolean | undefined;
  /**
   * "Write with AI" is offered (the contract's `aiWritable`). Omitted: offered on every editable
   * field except links.
   */
  aiWritable?: boolean | undefined;
  hint?: string | undefined;
  /** Choice and multiChoice: the options, in order. */
  options?: readonly BrainChoice[] | undefined;
  /** List, colours and multiChoice: most entries. */
  maxItems?: number | undefined;
  /** Text: most characters. */
  maxLength?: number | undefined;
  /**
   * Checks a hand edit before it is sent; returns a sentence for the user, or null. The API checks
   * again (rule 10).
   */
  validate?: ((value: BrainValue) => string | null) | undefined;
  /** The accepted value; null or blank when not filled in. */
  accepted: BrainValue | null;
  /** A pending AI draft, shown beside the accepted value until Accept or Reject. */
  draft: BrainValue | null;
};

export function isOpeningHours(value: BrainValue): value is OpeningHoursValue {
  return typeof value === 'object' && 'days' in value;
}

export type BrainSection = {
  id: string;
  title: string;
  description?: string | undefined;
  fields: readonly BrainField[];
};

export type BrainItemKind = 'service' | 'offer' | 'audience';

export type BrainItemStatus = 'accepted' | 'draft';

export type BrainItem = {
  id: string;
  status: BrainItemStatus;
  title: string;
  description: string | null;
  /** Services only. Null: no price shown ("price on request"). */
  price?: Money | null | undefined;
  /** Services only: "from", "per month", "Price on request" (100 characters). */
  priceNote?: string | null | undefined;
  /** Offers only: calendar dates (YYYY-MM-DD) in the business timezone. */
  startsOn?: string | null | undefined;
  endsOn?: string | null | undefined;
};

export type BrainEditorModel = {
  sections: readonly BrainSection[];
  items: Record<BrainItemKind, readonly BrainItem[]>;
};

export const ITEM_KINDS: readonly BrainItemKind[] = ['service', 'offer', 'audience'];

/** One pending AI draft: a field or a whole item. */
export type DraftTarget =
  | { type: 'field'; sectionId: string; key: string }
  | { type: 'item'; kind: BrainItemKind; id: string };

export function isBlankValue(value: BrainValue | null): boolean {
  if (value === null) return true;
  if (typeof value === 'boolean') return false;
  if (typeof value === 'string') return value.trim() === '';
  if (isOpeningHours(value)) return false;
  return value.every((entry) => entry.trim() === '');
}

export function draftTargets(model: BrainEditorModel): DraftTarget[] {
  const targets: DraftTarget[] = [];
  for (const section of model.sections) {
    for (const field of section.fields) {
      if (field.draft !== null)
        targets.push({ type: 'field', sectionId: section.id, key: field.key });
    }
  }
  for (const kind of ITEM_KINDS) {
    for (const item of model.items[kind]) {
      if (item.status === 'draft') targets.push({ type: 'item', kind, id: item.id });
    }
  }
  return targets;
}

export function countDrafts(model: BrainEditorModel): number {
  return draftTargets(model).length;
}

/** Required fields with no accepted value (a draft alone does not count). */
export function missingRequiredFields(model: BrainEditorModel): BrainField[] {
  return model.sections.flatMap((section) =>
    section.fields.filter((field) => field.required && isBlankValue(field.accepted)),
  );
}

/** The item form's raw text, before validation. */
export type BrainItemInput = {
  title: string;
  description: string;
  priceText: string;
  /** Services only. */
  priceNote: string;
  currency: string;
  startsOn: string;
  endsOn: string;
};

export type BrainItemValue = Omit<BrainItem, 'id' | 'status'>;

export type BrainItemErrors = Partial<
  Record<'title' | 'price' | 'priceNote' | 'startsOn' | 'endsOn', string>
>;

/** Limits of the Brain contract (shared/brain.ts): item names and price notes. */
export const BRAIN_ITEM_LIMITS = { title: 100, description: 1000, priceNote: 100 } as const;

export type BrainItemValidation =
  { ok: true; value: BrainItemValue } | { ok: false; errors: BrainItemErrors };

/** Client-side checks for quick feedback. The API validates again (CLAUDE.md rule 10). */
export function validateBrainItem(kind: BrainItemKind, input: BrainItemInput): BrainItemValidation {
  const errors: BrainItemErrors = {};
  const title = input.title.trim();
  const description = input.description.trim() === '' ? null : input.description.trim();
  if (title === '') errors.title = 'Enter a name.';
  else if (title.length > BRAIN_ITEM_LIMITS.title) {
    errors.title = `Keep the name under ${String(BRAIN_ITEM_LIMITS.title)} characters.`;
  }

  const value: BrainItemValue = { title, description };

  if (kind === 'service') {
    const note = input.priceNote.trim();
    value.priceNote = note === '' ? null : note;
    if (note.length > BRAIN_ITEM_LIMITS.priceNote) {
      errors.priceNote = `Keep the note under ${String(BRAIN_ITEM_LIMITS.priceNote)} characters.`;
    }
    if (input.priceText.trim() === '') {
      value.price = null;
    } else {
      const parsed = parseMoneyInput(input.priceText, input.currency);
      if (parsed.ok) {
        value.price = { amountMinor: parsed.amountMinor, currency: input.currency };
      } else if (parsed.reason === 'too_many_decimals') {
        errors.price = `Use at most ${String(currencyDigits(input.currency) ?? 0)} decimal places.`;
      } else {
        errors.price = 'Enter a price such as 1500 or 1500.50.';
      }
    }
  }

  if (kind === 'offer') {
    value.startsOn = input.startsOn === '' ? null : input.startsOn;
    value.endsOn = input.endsOn === '' ? null : input.endsOn;
    // ISO calendar dates compare correctly as strings.
    if (value.startsOn !== null && value.endsOn !== null && value.endsOn < value.startsOn) {
      errors.endsOn = 'The end date must be on or after the start date.';
    }
  }

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

/**
 * Fields that offer "Write with AI": never read-only (scanned) fields; otherwise the contract's
 * `aiWritable` (D17: never names, links, phones, emails, testimonials or brand assets).
 */
export function supportsWriteWithAi(field: BrainField): boolean {
  if (field.readOnly) return false;
  return field.aiWritable ?? field.kind !== 'url';
}
