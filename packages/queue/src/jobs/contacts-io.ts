/**
 * Contact import and export jobs (Week 2 plan day 12; contracts shared/contact-imports.ts; D19, D24).
 * The handlers live in apps/worker (they need storage and the AI layer); the types are here so the API
 * can queue them. Payloads hold IDs only (CLAUDE.md rule 8): the file, the mapping and the filters
 * are read from the import or export row.
 *
 * - `contacts.import_preview` (default queue): checks the real file type, reads the sheet, finds the
 *   header row and suggests a mapping (rules, then a light AI task for the columns still unmapped).
 * - `contacts.import_run` (default queue): imports in batches of 500. Each batch and the resume point
 *   (processed_rows) are saved in one serializable transaction, so a retry continues where the last
 *   batch ended and never imports a row twice. A cancel stops it after the current batch.
 * - `contacts.import_cleanup` (default queue, scheduleTask): `stage: upload` an hour after the upload
 *   link (an upload never completed fails as `upload_expired`); `stage: files` 7 days after the end
 *   (the uploaded file and the error report are deleted).
 * - `contacts.export_run` (default queue): writes the CSV to the private bucket.
 * - `contacts.export_cleanup` (default queue, scheduleTask): deletes the file when it expires (24 h).
 * - `contacts.file_cleanup` (default queue, scheduleTask): deletes a file about one contact (D37) after an hour.
 */
import { z } from 'zod';
import { jobPayloadBaseSchema, jobType } from '../job-type.js';

/** An import upload not completed within this time is removed. */
export const CONTACT_IMPORT_UPLOAD_EXPIRY_MS = 60 * 60 * 1000;
/** The uploaded file and the error report are kept this long after an import ends. */
export const CONTACT_IMPORT_FILES_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** An export file is kept this long (D19); its download links last 15 minutes. */
export const CONTACT_EXPORT_FILE_KEPT_MS = 24 * 60 * 60 * 1000;

/** A file about one contact is kept this long (D37); its download link lasts 15 minutes. */
export const CONTACT_FILE_KEPT_MS = 60 * 60 * 1000;

export const contactImportPreviewJob = jobType({
  name: 'contacts.import_preview',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ importId: z.uuid() }),
  jobId: (payload) => `contact-import-preview-${payload.importId}`,
});

export const contactImportRunJob = jobType({
  name: 'contacts.import_run',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ importId: z.uuid() }),
  jobId: (payload) => `contact-import-run-${payload.importId}`,
});

export const contactImportCleanupJob = jobType({
  name: 'contacts.import_cleanup',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ importId: z.uuid(), stage: z.enum(['upload', 'files']) }),
  jobId: (payload) => `contact-import-cleanup-${payload.stage}-${payload.importId}`,
  restartAfterMs: 60 * 60 * 1000,
});

export const contactExportRunJob = jobType({
  name: 'contacts.export_run',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ exportId: z.uuid() }),
  jobId: (payload) => `contact-export-${payload.exportId}`,
});

export const contactExportCleanupJob = jobType({
  name: 'contacts.export_cleanup',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ exportId: z.uuid() }),
  jobId: (payload) => `contact-export-cleanup-${payload.exportId}`,
  restartAfterMs: 60 * 60 * 1000,
});

export const contactFileCleanupJob = jobType({
  name: 'contacts.file_cleanup',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ fileId: z.uuid() }),
  jobId: (payload) => `contact-file-cleanup-${payload.fileId}`,
  restartAfterMs: 60 * 60 * 1000,
});

/** What `contacts.import_run` returns: counts only. */
export interface ContactImportRunResult {
  outcome: 'completed' | 'cancelled' | 'skipped' | 'failed';
  processedRows: number;
}
