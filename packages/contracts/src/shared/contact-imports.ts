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
 * POST …/contacts/imports/{importId}/error-report-link    → signedDownloadSchema (CSV: row number and reason only; 15 minutes)
 *
 * Export (contacts.export: Owner, Admin; logged with the filters and row count)
 * POST …/contacts/exports              contactFiltersSchema → 202 contactExportSchema
 * GET  …/contacts/exports/{exportId}                       → contactExportSchema (poll while queued/running)
 * POST …/contacts/exports/{exportId}/link                  → signedDownloadSchema (15 minutes; a new link
 *                                                           can be made while the file exists, 24 hours)
 *
 * Import flow: one call creates the import and returns the signed upload link (CONTACT_IMPORT_FILE_TYPES,
 * 20 MB); the browser PUTs the file; …/complete starts the preview job (the first sheet of a workbook;
 * 50,000 rows at most, else `too_many_rows`); `preview_ready` carries 20 rows, the importable fields
 * and a suggested mapping; …/start sends the confirmed mapping and the consent basis per channel; the
 * job imports in batches of 500, normalises phones and emails, and reports counts.
 *
 * Matching: a row whose phone (else email) matches one existing contact updates it: only empty fields
 * are filled, tags are added, consent is added; nothing is overwritten (`updated`). A row whose phone
 * matches one contact and email another updates the phone match and flags the pair (`duplicates`).
 * A row repeating an earlier row of the same file is merged into it. Rows with neither a valid phone
 * nor a valid email are not imported (`failed`, in the error report).
 *
 * Consent: `consented` writes a `granted` record (source `import`, wording = the basis label plus the
 * user's note). `not_consented` and `unknown` write nothing (no record = no messages); an import never
 * withdraws consent a contact already has.
 *
 * Activity: one entry when an import starts and one when it ends (file name, counts); each contact
 * gets a `contact.imported` timeline event. Export: one entry with the filters and row count.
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

/** Built-in importable fields. Custom fields are `custom:{fieldId}`. */
export const CONTACT_IMPORT_BASE_FIELDS = ['name', 'phone', 'email', 'city', 'tags'] as const;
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
  suggestedMapping: z.array(
    z.strictObject({ column: z.int().nonnegative(), field: importFieldIdSchema.nullable() }),
  ),
});
export type ImportPreview = z.infer<typeof importPreviewSchema>;

// ---- Consent basis ---------------------------------------------------------------------------------------

/** Draft wording, Raja to confirm (D19). `allowsMessages: false` means the contacts cannot be messaged. */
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
    /** Required for `consented`: how and when they agreed (kept as the consent wording). */
    note: z.string().trim().min(5).max(500).optional(),
  })
  .refine((value) => value.basis !== 'consented' || value.note !== undefined, {
    error: 'Say how and when they agreed',
    path: ['note'],
  });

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
  /** `counts.failed > 0` and the report is ready. */
  hasErrorReport: z.boolean(),
  createdAt: isoDate,
  finishedAt: isoDate.nullable(),
});
export type ContactImport = z.infer<typeof contactImportSchema>;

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
  { key: 'consentEmail', header: 'Email consent' },
  /** ISO 8601 in the business's timezone. */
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
