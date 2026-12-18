/**
 * How accepted Brain field values are stored (Week 2 plan day 8; D17): `business_brain.fields` is one
 * JSON object keyed by field key (contracts BRAIN_FIELDS), each entry
 * `{ value, source, updatedAt, updatedByType, updatedByUserId }`. Only accepted values live there;
 * drafts are rows of brain_drafts.
 *
 * Shared by the API (read and write) and the search-memory job (read), so both read the column the
 * same way. Reading is defensive: an entry that does not match its field's value schema (a field
 * whose shape changed, a hand-edited row) is skipped and treated as empty, never passed on.
 */
import {
  actorTypeSchema,
  BRAIN_FIELD_KEYS,
  BRAIN_FIELD_VALUE_SCHEMAS,
  brainSourceSchema,
  type BrainFieldKey,
} from '@marketing-os/contracts';
import { z } from 'zod';

const storedEntrySchema = z.object({
  value: z.unknown(),
  source: brainSourceSchema,
  updatedAt: z.iso.datetime({ offset: false }),
  updatedByType: actorTypeSchema,
  updatedByUserId: z.uuid().nullable(),
});

export interface StoredBrainField {
  value: unknown;
  source: z.infer<typeof brainSourceSchema>;
  /** ISO 8601, UTC. */
  updatedAt: string;
  updatedByType: z.infer<typeof actorTypeSchema>;
  updatedByUserId: string | null;
}

export type StoredBrainFields = Partial<Record<BrainFieldKey, StoredBrainField>>;

const KNOWN_KEYS = new Set<string>(BRAIN_FIELD_KEYS);

/** The accepted fields in `business_brain.fields`; invalid or unknown entries are left out. */
export function readStoredBrainFields(json: unknown): StoredBrainFields {
  const out: StoredBrainFields = {};
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return out;
  for (const [key, raw] of Object.entries(json)) {
    if (!KNOWN_KEYS.has(key)) continue;
    const fieldKey = key as BrainFieldKey;
    const entry = storedEntrySchema.safeParse(raw);
    if (!entry.success) continue;
    const value = BRAIN_FIELD_VALUE_SCHEMAS[fieldKey].safeParse(entry.data.value);
    if (!value.success) continue;
    out[fieldKey] = {
      value: value.data,
      source: entry.data.source,
      updatedAt: entry.data.updatedAt,
      updatedByType: entry.data.updatedByType,
      updatedByUserId: entry.data.updatedByUserId,
    };
  }
  return out;
}
