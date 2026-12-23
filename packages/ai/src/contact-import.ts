/**
 * Column mapping suggestions for a contact import (Week 2 plan day 12; D24; contracts
 * shared/contact-imports.ts). Task `contacts.import_mapping`, light.
 *
 * Only for the columns the header and value rules could not place. The model gets each such column's
 * header and at most 5 sample values (never the whole file), and the fields still free. It answers
 * one field (or none) per column, with a confidence and a short reason.
 *
 * The answer is untrusted: a field the column cannot take, a field used twice or a column that was not
 * asked about is dropped. Returns [] when the answer does not fit; AI errors (paused, allowance,
 * outage) are thrown and the caller keeps the rules' suggestions, so an import never waits on AI.
 * Sample values are quoted data between markers; the model is told never to follow instructions in
 * them. A suggestion only pre-fills the mapping the user confirms (CLAUDE.md rule 21).
 */
import { z } from 'zod';
import type { Ai } from './ai.js';
import { quoted, UNTRUSTED_RULES } from './brain-draft.js';
import type { JsonOutputSchema } from './provider.js';

export const CONTACT_IMPORT_MAPPING_AI_TASK = 'contacts.import_mapping';
/** At most this many sample rows per column go to the model. */
export const IMPORT_MAPPING_SAMPLE_ROWS = 5;
const SAMPLE_MAX_CHARS = 60;
const HEADER_MAX_CHARS = 80;
const MAX_COLUMNS = 60;

export interface ImportMappingColumn {
  index: number;
  header: string;
  /** Sample cell values (at most IMPORT_MAPPING_SAMPLE_ROWS are used). */
  samples: readonly string[];
}

export interface ImportMappingField {
  id: string;
  label: string;
  /** e.g. "phone number", "date", "one of: Gold, Silver" */
  hint: string;
}

export interface ImportMappingSuggestion {
  column: number;
  field: string;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

const outputSchema: JsonOutputSchema = {
  name: 'import_mapping',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['mappings'],
    properties: {
      mappings: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['column', 'field', 'confidence', 'reason'],
          properties: {
            column: { type: 'integer' },
            field: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            reason: { type: 'string' },
          },
        },
      },
    },
  },
};

const answerSchema = z.object({
  mappings: z.array(
    z.object({
      column: z.int(),
      field: z.string().nullable(),
      confidence: z.enum(['high', 'medium', 'low']),
      reason: z.string(),
    }),
  ),
});

const clip = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

function rules(fields: readonly ImportMappingField[]): string {
  const list = fields.map((field) => `- ${field.id}: ${field.label} (${field.hint})`).join('\n');
  return [
    'You help a small business import its contact list from a spreadsheet.',
    'For each column given, choose the one field below that the column holds, or null when none fits',
    'or you are unsure. Never use a field for two columns. Judge from the header and the sample',
    'values together. Give a confidence (high, medium or low) and a reason of at most 15 plain words',
    'that a shop owner understands, for example "The values look like Indian mobile numbers".',
    UNTRUSTED_RULES,
    'Fields:',
    list,
  ].join('\n');
}

/** Reads the model's answer: only allowed fields, each once, only for the columns asked about. */
export function readImportMappingAnswer(
  json: unknown,
  columns: readonly ImportMappingColumn[],
  fields: readonly ImportMappingField[],
): ImportMappingSuggestion[] {
  const parsed = answerSchema.safeParse(json);
  if (!parsed.success) return [];
  const asked = new Set(columns.map((column) => column.index));
  const allowed = new Set(fields.map((field) => field.id));
  const usedFields = new Set<string>();
  const usedColumns = new Set<number>();
  const out: ImportMappingSuggestion[] = [];
  for (const item of parsed.data.mappings) {
    if (item.field === null || !asked.has(item.column) || usedColumns.has(item.column)) continue;
    if (!allowed.has(item.field) || usedFields.has(item.field)) continue;
    const reason = clip(item.reason, 200);
    usedFields.add(item.field);
    usedColumns.add(item.column);
    out.push({
      column: item.column,
      field: item.field,
      confidence: item.confidence,
      reason: reason === '' ? 'Suggested by AI from the header and sample values' : reason,
    });
  }
  return out;
}

/** Suggestions for the unmapped columns ([] when nothing fits). AI errors are thrown. */
export async function suggestImportMapping(
  ai: Pick<Ai, 'generateJson'>,
  input: {
    columns: readonly ImportMappingColumn[];
    fields: readonly ImportMappingField[];
    jobId?: string | undefined;
  },
): Promise<ImportMappingSuggestion[]> {
  const columns = input.columns.slice(0, MAX_COLUMNS);
  if (columns.length === 0 || input.fields.length === 0) return [];
  const body = columns
    .map((column) => {
      const samples = column.samples
        .slice(0, IMPORT_MAPPING_SAMPLE_ROWS)
        .map((value) => clip(value, SAMPLE_MAX_CHARS))
        .filter((value) => value !== '');
      return [
        `column ${String(column.index)}`,
        `header: ${clip(column.header, HEADER_MAX_CHARS)}`,
        `samples: ${samples.length === 0 ? '(empty)' : samples.join(' | ')}`,
      ].join('\n');
    })
    .join('\n\n');
  const { json } = await ai.generateJson(CONTACT_IMPORT_MAPPING_AI_TASK, {
    instructions: rules(input.fields),
    input: quoted('COLUMNS', body),
    schema: outputSchema,
    maxOutputTokens: 1500,
    jobId: input.jobId,
  });
  return readImportMappingAnswer(json, columns, input.fields);
}
