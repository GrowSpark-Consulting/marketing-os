/**
 * Contact import and export (V1 plan 9.2; Week 2 plan day 12; D19, D20). Requested by Developer B
 * (apps/web/docs/contract-requests/contacts-import-export.md).
 *
 * Import (Owner, Admin, Editor: drafts.write)
 * POST /api/v1/businesses/{businessId}/contacts/imports   createContactImportRequestSchema → 201 createContactImportResponseSchema
 * POST …/contacts/imports/{importId}/complete             → 202 contactImportSchema (status `reading`: the preview job starts)
 * GET  …/contacts/imports/{importId}                      → contactImportSchema (any member; poll every 2 s while reading/importing)
 * POST …/contacts/imports/{importId}/start   startContactImportRequestSchema → 202 contactImportSchema (status `importing`)
 * POST …/contacts/imports/{importId}/cancel               → contactImportSchema (before start, or stops after the current batch)
 * POST …/contacts/imports/{importId}/error-report-link    → signedDownloadSchema (CSV; 15 minutes) (drafts.write)
 * GET  …/contacts/imports              ?cursor&limit       → contactImportListSchema (day 12; any member; newest first)
 *
 * Export (contacts.export: Owner, Admin; logged with the filters and row count)
 * POST …/contacts/exports              contactFiltersSchema → 202 contactExportSchema
 * GET  …/contacts/exports              ?cursor&limit       → contactExportListSchema (day 12; newest first)
 * GET  …/contacts/exports/{exportId}                       → contactExportSchema (poll while queued/running)
 * POST …/contacts/exports/{exportId}/link                  → signedDownloadSchema (15 minutes; a new link
 *                                                           can be made while the file exists, 24 hours)
 *
 * Day 12 additions (all optional in responses, so older mocks still parse; D24):
 * - Start takes `matchRule` (CONTACT_IMPORT_MATCH_RULES, default `fill_empty`).
 * - Suggestions carry `confidence`, `reason` and `source` (header, values, ai or none). AI is used
 *   only for columns the header and value rules could not place, with at most 5 sample rows, and
 *   only when the business's AI is available; otherwise the rules alone answer. Never blocks.
 * - The import carries `matchRule`, `importTag`, `cancelRequested`, `progressPercent`, `counts.skipped`.
 * - Error report CSV columns: Row, Column, Value, Reason (CONTACT_IMPORT_ROW_ISSUES, plain words).
 *   It lists rows not imported and notes on rows imported in part (a second phone left out, …).
 *   Values are neutralised against formulas. The file and the report are deleted 7 days after the
 *   import ends.
 * - Imported contacts never count as new leads: no `lead.received`, no lead automations (docs/events).
 * - With storage not configured (no STORAGE_ENDPOINT) create, complete, error-report-link, export
 *   and link answer 503 SERVICE_UNAVAILABLE.
 *
 * Import flow: one call creates the import and returns the signed upload link (CONTACT_IMPORT_FILE_TYPES,
 * 20 MB); the browser PUTs the file; …/complete starts the preview job (the first sheet of a workbook;
 * 50,000 rows at most, else `too_many_rows`); `preview_ready` carries 20 rows, the importable fields
 * and a suggested mapping; …/start sends the confirmed mapping and the consent basis per channel; the
 * job imports in batches of 500, normalises phones and emails, and reports counts.
 *
 * Matching (`matchRule`, default `fill_empty`): a row whose phone (else email) matches one existing
 * contact updates it: only empty fields are filled, tags are added, consent is added only on a
 * channel with no record yet; nothing is overwritten (`updated`). A row whose phone matches one
 * contact and email another updates the phone match and flags the pair (`duplicates`). `skip` leaves
 * a matching contact alone (`skipped`); `create_duplicate` creates a new contact flagged for review.
 * A row repeating an earlier row of the same file is merged into it. Rows with neither a valid phone
 * nor a valid email are not imported (`failed`, in the error report).
 *
 * Consent: `consented` writes a `granted` record (source `import`, wording = `importConsentStatement` plus
 * the user's note). `not_consented` and `unknown` write nothing (no record = no messages); an import never
 * withdraws consent a contact already has, and never replaces an existing record of that channel.
 * Consent is never read from the file.
 *
 * Activity: one entry when an import starts and one when it ends (IDs and counts, never the file name
 * or personal data); each contact gets a `contact.imported` timeline event (new contacts also
 * `contact.created` with source `import`). Export: one entry with the filters and row count.
 *
 * Export file: CSV, UTF-8 with BOM, columns CONTACT_EXPORT_COLUMNS then one per active custom field
 * (header = its label). Cells starting with = + - @ tab or carriage return get a leading apostrophe
 * (CSV formula injection), except cells that strictly match a plain number (`^\d+(\.\d+)?$`) or
 * `^\+\d{6,15}$` (an E.164 phone, e.g. +919840011111), which cannot hold a formula and must stay
 * clean for re-import into a CRM. At most 100,000 rows
 * (`too_many_rows`: narrow the filters).
 *
 * Idempotency-Key (D15) on create, complete, start, cancel and export.
 * Errors: 400 (mapping, consent, file type and size: `details.issues[].path`), 401, 403, 404,
 * 409 CONFLICT `invalid_state` (e.g. start before preview_ready) or `export_expired`, 503.
 */
import { z } from 'zod';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { CONSENT_CHANNELS, type ConsentChannel } from './contacts.js';
import { CONTACT_IMPORT_FILE_TYPES, signedUploadSchema, uploadRequestSchema } from './storage.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

export const CONTACT_IMPORT_CONFLICT_REASONS = ['invalid_state', 'export_expired'] as const;

// ---- Create and upload ---------------------------------------------------------------------------------

export const createContactImportRequestSchema = uploadRequestSchema(CONTACT_IMPORT_FILE_TYPES);

export const CONTACT_IMPORT_STATUSES = [
  'uploading',
  'reading',
  'preview_ready',
  'importing',
  'completed',
  'failed',
  'cancelled',
] as const;

export const CONTACT_IMPORT_FAILURE_REASONS = [
  'upload_expired',
  /** Complete was called but the file is not there, or its size differs from the declared one. */
  'upload_missing',
  /** The real file type (first bytes) is not CSV or XLSX. */
  'wrong_type',
  'empty_file',
  'no_header_row',
  'too_many_rows',
  /** Not readable: wrong encoding, damaged file. */
  'unreadable',
  'password_protected',
  'import_failed',
] as const;

// ---- Fields and mapping --------------------------------------------------------------------------------

/**
 * Built-in importable fields. Custom fields are `custom:{fieldId}`. Added on day 12 (additive):
 * `firstName` and `lastName` (joined into the name when no full-name column is mapped; a full name
 * wins), `leadStatus` (synonyms such as "won" → customer, "follow up" → contacted) and
 * `customerValue` (an amount in the business currency, e.g. "₹1,500.50"; kept only for customers).
 */
export const CONTACT_IMPORT_BASE_FIELDS = [
  'name',
  'phone',
  'email',
  'city',
  'tags',
  'firstName',
  'lastName',
  'leadStatus',
  'customerValue',
] as const;
export const importFieldIdSchema = z.union([
  z.enum(CONTACT_IMPORT_BASE_FIELDS),
  z.templateLiteral(['custom:', z.uuid()]),
]);
export type ImportFieldId = z.infer<typeof importFieldIdSchema>;

export const importFieldSchema = z.strictObject({
  id: importFieldIdSchema,
  label: z.string(),
  /** Phone and email identify a contact: at least one must be mapped. */
  identifies: z.boolean(),
  /** `tags`: one cell, comma-separated. */
  note: z.string().nullable(),
});

/** How sure a mapping suggestion is (day 12). */
export const IMPORT_SUGGESTION_CONFIDENCES = ['high', 'medium', 'low'] as const;
/**
 * Where a suggestion came from: `header` (the column name, e.g. "Mobile No" → phone), `values`
 * (what the cells hold, e.g. emails), `ai` (a light AI task given the headers and at most 5 sample
 * rows; only for columns still unmapped) or `none` (no suggestion).
 */
export const IMPORT_SUGGESTION_SOURCES = ['header', 'values', 'ai', 'none'] as const;

export const importSuggestionSchema = z.strictObject({
  column: z.int().nonnegative(),
  field: importFieldIdSchema.nullable(),
  /** Day 12 (additive): null when `field` is null. */
  confidence: z.enum(IMPORT_SUGGESTION_CONFIDENCES).nullable().optional(),
  /** Day 12 (additive): one plain sentence, e.g. "The column is called “Mobile No”". */
  reason: z.string().max(200).nullable().optional(),
  source: z.enum(IMPORT_SUGGESTION_SOURCES).optional(),
});
export type ImportSuggestion = z.infer<typeof importSuggestionSchema>;

export const CSV_ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1252'] as const;
export const CSV_DELIMITERS = [',', ';', '\t'] as const;

export const importPreviewSchema = z.strictObject({
  /** The sheet read from a workbook (the first one); null for CSV. */
  sheetName: z.string().nullable(),
  /** Empty headers are named by position, e.g. "Column C". */
  columns: z.array(z.strictObject({ index: z.int().nonnegative(), header: z.string() })),
  /** Up to 20 rows, cell text in column order. */
  rows: z.array(z.array(z.string())).max(20),
  /** Data rows in the file (header excluded). */
  totalRows: z.int().nonnegative(),
  /** What can be mapped: the base fields and this business's active custom fields. */
  fields: z.array(importFieldSchema),
  suggestedMapping: z.array(importSuggestionSchema),
  /** Day 12 (additive). 1-based row of the header in the file (rows above it are skipped). */
  headerRowNumber: z.int().positive().optional(),
  /** Day 12 (additive). How a CSV was read; null for a workbook. */
  csv: z
    .strictObject({
      encoding: z.enum(CSV_ENCODINGS),
      delimiter: z.enum(CSV_DELIMITERS),
    })
    .nullable()
    .optional(),
});
export type ImportPreview = z.infer<typeof importPreviewSchema>;

// ---- Consent basis ---------------------------------------------------------------------------------------

/**
 * The old answers, only until the web app shows the approved ones: IMPORT_CONSENT_OPTIONS (consent-wording.ts, D19). Do not use
 * them for anything new. `allowsMessages: false` means the contacts cannot be messaged.
 */
export const CONSENT_BASIS_OPTIONS = Object.freeze([
  {
    value: 'consented',
    label: 'They agreed to get messages from us on this channel',
    description: 'Say how and when they agreed. We keep this as proof.',
    allowsMessages: true,
  },
  {
    value: 'not_consented',
    label: 'They did not agree',
    description: 'They are imported, but no messages are sent on this channel.',
    allowsMessages: false,
  },
  {
    value: 'unknown',
    label: "I'm not sure",
    description: 'Treated as no consent: no messages are sent on this channel.',
    allowsMessages: false,
  },
] as const);
export const CONSENT_BASES = ['consented', 'not_consented', 'unknown'] as const;
export const consentBasisSchema = z.enum(CONSENT_BASES);

const channelConsentSchema = z
  .strictObject({
    basis: consentBasisSchema,
    /** Required for `consented`: how and when they agreed (kept as proof, after the statement). */
    note: z.string().trim().min(5).max(500).optional(),
  })
  .refine((value) => value.basis !== 'consented' || value.note !== undefined, {
    error: 'Say how and when they agreed',
    path: ['note'],
  });

/**
 * A row whose phone (else email) matches an existing contact (day 12; chosen per import):
 * - `fill_empty` (default): only empty fields are filled; the row's tags and the import tag are added
 *   and a timeline entry is written. Nothing is ever overwritten (`updated`).
 * - `skip`: the contact is left exactly as it is (`skipped`).
 * - `create_duplicate`: a new contact is created and flagged as a duplicate for review (`created`
 *   and `duplicates`). Two contacts are never merged.
 * Rows repeating an earlier row of the same file are always merged into it (fill empty fields).
 */
export const CONTACT_IMPORT_MATCH_RULES = ['fill_empty', 'skip', 'create_duplicate'] as const;
export type ContactImportMatchRule = (typeof CONTACT_IMPORT_MATCH_RULES)[number];

/** Labels for the match-rule step (plain words). */
export const CONTACT_IMPORT_MATCH_RULE_OPTIONS = Object.freeze([
  {
    value: 'fill_empty',
    label: 'Fill in missing details',
    description: 'Keep what you already have and only add details that are empty. Recommended.',
  },
  {
    value: 'skip',
    label: 'Skip them',
    description: 'Contacts you already have are left exactly as they are.',
  },
  {
    value: 'create_duplicate',
    label: 'Add them again and flag as duplicates',
    description: 'A second contact is created; you review the pair in Duplicates.',
  },
] as const satisfies readonly {
  value: ContactImportMatchRule;
  label: string;
  description: string;
}[]);

export const startContactImportRequestSchema = z
  .strictObject({
    /** Every column once; `field: null` skips the column. */
    mapping: z
      .array(
        z.strictObject({ column: z.int().nonnegative(), field: importFieldIdSchema.nullable() }),
      )
      .min(1)
      .max(200),
    consent: z.strictObject({
      whatsapp: channelConsentSchema,
      email: channelConsentSchema,
    } satisfies Record<ConsentChannel, typeof channelConsentSchema>),
    /** Day 12 (additive): what a row matching an existing contact does. Default `fill_empty`. */
    matchRule: z.enum(CONTACT_IMPORT_MATCH_RULES).optional(),
  })
  .superRefine((body, ctx) => {
    const columns = body.mapping.map((entry) => entry.column);
    if (new Set(columns).size !== columns.length) {
      ctx.addIssue({ code: 'custom', path: ['mapping'], message: 'Each column once' });
    }
    const seen = new Map<string, number>();
    body.mapping.forEach((entry, index) => {
      if (entry.field === null) return;
      if (seen.has(entry.field)) {
        ctx.addIssue({
          code: 'custom',
          path: ['mapping', index, 'field'],
          message: 'This field is already used by another column',
          params: { reason: 'field_mapped_twice' },
        });
      }
      seen.set(entry.field, index);
    });
    if (!seen.has('phone') && !seen.has('email')) {
      ctx.addIssue({
        code: 'custom',
        path: ['mapping'],
        message: 'Choose a phone or an email column',
        params: { reason: 'identifier_missing' },
      });
    }
  });
export type StartContactImportRequest = z.infer<typeof startContactImportRequestSchema>;

// ---- The import --------------------------------------------------------------------------------------------

export const contactImportCountsSchema = z.strictObject({
  totalRows: z.int().nonnegative(),
  /** Rows handled so far (while importing). */
  processedRows: z.int().nonnegative(),
  created: z.int().nonnegative(),
  updated: z.int().nonnegative(),
  /** Duplicate pairs flagged for review. */
  duplicates: z.int().nonnegative(),
  /** Rows not imported (in the error report). */
  failed: z.int().nonnegative(),
  /** Day 12 (additive): rows matching an existing contact left alone (`skip`). */
  skipped: z.int().nonnegative().optional(),
});

export const contactImportSchema = z.strictObject({
  id: uuid,
  fileName: z.string(),
  sizeBytes: z.int().positive(),
  status: z.enum(CONTACT_IMPORT_STATUSES),
  failureReason: z.enum(CONTACT_IMPORT_FAILURE_REASONS).nullable(),
  /** From `preview_ready` on. */
  preview: importPreviewSchema.nullable(),
  /** Once started. */
  mapping: startContactImportRequestSchema.shape.mapping.nullable(),
  consent: z
    .record(
      z.enum(CONSENT_CHANNELS),
      z.strictObject({ basis: consentBasisSchema, note: z.string().nullable() }),
    )
    .nullable(),
  /** Once started (processedRows grows while importing). */
  counts: contactImportCountsSchema.nullable(),
  /** The report is ready: rows not imported, and notes on rows imported in part (day 12). */
  hasErrorReport: z.boolean(),
  createdAt: isoDate,
  finishedAt: isoDate.nullable(),
  /** Day 12 (additive): once started. */
  matchRule: z.enum(CONTACT_IMPORT_MATCH_RULES).nullable().optional(),
  /** Day 12 (additive): the tag every imported contact gets, e.g. "Import 19 Dec 2026"; once started. */
  importTag: z.string().nullable().optional(),
  /** Day 12 (additive): a cancel was asked while importing; it stops after the current batch. */
  cancelRequested: z.boolean().optional(),
  /** Day 12 (additive): 0–100 while importing (processedRows / totalRows). */
  progressPercent: z.int().min(0).max(100).nullable().optional(),
});
export type ContactImport = z.infer<typeof contactImportSchema>;

/** GET …/contacts/imports: newest first; `preview` is null in the list (read one import for it). */
export const contactImportListSchema = apiListSchema(contactImportSchema);
export const listContactImportsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
});

/** Plain-words reasons of the error report (column "Reason"), by code. */
export const CONTACT_IMPORT_ROW_ISSUES = Object.freeze({
  no_identifier: 'No valid phone number or email: row not imported',
  invalid_phone: 'Not a valid phone number',
  invalid_email: 'Not a valid email address',
  extra_phone_ignored: 'More than one phone number: only the first valid one was imported',
  extra_email_ignored: 'More than one email: only the first valid one was imported',
  too_long: 'Too long: left out',
  invalid_number: 'Not a number: left out',
  invalid_date: 'Not a date: left out',
  unknown_choice: 'Not one of the field’s choices: left out',
  unknown_lead_status: 'Lead status not recognised: kept as New',
  invalid_amount: 'Not an amount: customer value left out',
  too_many_tags: 'More than 20 tags: the rest were left out',
  kept_existing: 'The contact already has a different value: kept the existing one',
  row_failed: 'This row could not be saved',
} as const);
export type ContactImportRowIssue = keyof typeof CONTACT_IMPORT_ROW_ISSUES;

export const createContactImportResponseSchema = z.strictObject({
  import: contactImportSchema,
  upload: signedUploadSchema,
});

// ---- Export ------------------------------------------------------------------------------------------------

export const CONTACT_EXPORT_MAX_ROWS = 100_000;

/** Column order of the CSV (English headers), before the custom fields. */
export const CONTACT_EXPORT_COLUMNS = Object.freeze([
  { key: 'name', header: 'Name' },
  { key: 'phone', header: 'Phone' },
  { key: 'email', header: 'Email' },
  { key: 'city', header: 'City' },
  { key: 'source', header: 'Source' },
  { key: 'leadStatus', header: 'Lead status' },
  /** Major units with the currency's decimals, e.g. 1500.00. */
  { key: 'customerValue', header: 'Customer value' },
  { key: 'currency', header: 'Currency' },
  /** Comma-separated. */
  { key: 'tags', header: 'Tags' },
  /** granted, withdrawn or empty. */
  { key: 'consentWhatsapp', header: 'WhatsApp consent' },
  /** Day 12: when the latest WhatsApp record was made, `YYYY-MM-DD HH:mm` in the business's timezone. */
  { key: 'consentWhatsappAt', header: 'WhatsApp consent date' },
  { key: 'consentEmail', header: 'Email consent' },
  { key: 'consentEmailAt', header: 'Email consent date' },
  /** `YYYY-MM-DD HH:mm` in the business's timezone (Excel reads it as a date). */
  { key: 'createdAt', header: 'Created' },
] as const);

export const CONTACT_EXPORT_STATUSES = ['queued', 'running', 'completed', 'failed'] as const;

export const contactExportSchema = z.strictObject({
  id: uuid,
  status: z.enum(CONTACT_EXPORT_STATUSES),
  failureReason: z.enum(['too_many_rows', 'export_failed']).nullable(),
  /** The job to poll (GET …/jobs/{jobId}), or poll this export. */
  jobId: z.string().nullable(),
  rowCount: z.int().nonnegative().nullable(),
  fileName: z.string().nullable(),
  createdAt: isoDate,
  finishedAt: isoDate.nullable(),
  /** When the file is deleted (24 hours after it was made); then start a new export. */
  fileExpiresAt: isoDate.nullable(),
});
export type ContactExport = z.infer<typeof contactExportSchema>;

/** GET …/contacts/exports: newest first. */
export const contactExportListSchema = apiListSchema(contactExportSchema);
export const listContactExportsQuerySchema = paginationQuerySchema.extend({
  cursor: uuid.optional(),
});

/** A plain number with no sign: `1500` or `1500.00`. */
const PLAIN_NUMBER = /^\d+(\.\d+)?$/;
/** `+` and 6 to 15 digits, nothing else (an E.164 phone). */
const PLUS_PHONE = /^\+\d{6,15}$/;

/**
 * The CSV formula-injection rule of the export (and any CSV we write). Only a cell that is exactly a
 * plain number or exactly `+` followed by 6–15 digits skips the apostrophe; any other character
 * (`+1+cmd`, `-1+2`, a sign, a space) gets it.
 */
export function neutraliseCsvCell(value: string): string {
  if (PLAIN_NUMBER.test(value) || PLUS_PHONE.test(value)) return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}
