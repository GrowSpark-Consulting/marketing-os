/**
 * Files: signed uploads and downloads (Week 2 plan days 9 and 12; D20 file storage).
 *
 * The browser never sends a file through our API: it asks a module route for a signed link, PUTs the
 * file straight to object storage (Cloudflare R2; MinIO locally), then tells the module route it is
 * done. The server chooses every object key (`businesses/{businessId}/…`); a key is never sent to
 * the browser and never contains the user's file name.
 *
 * How to upload with a `SignedUpload`:
 *   fetch(upload.url, { method: upload.method, headers: upload.headers, body: file })
 * - Send exactly the headers given (`Content-Type` is part of the signature). Do not set
 *   Content-Length yourself: the browser sends the file's size, which must equal the `sizeBytes`
 *   declared when asking for the link (it is signed too).
 * - The link works until `expiresAt` (15 minutes). After that, ask for a new one.
 * - A 403 from storage means the link expired or the file differs from what was declared.
 * - The real file type is checked again from the file's first bytes after upload; the declared
 *   type and the file name extension are never trusted alone.
 *
 * Downloads of private files (import error reports, exports) are `SignedDownload` links valid for
 * 15 minutes. Public media (images on customer sites and ads) are plain URLs on the public media
 * address (D21), built by the server.
 */
import { z } from 'zod';

const isoDate = z.iso.datetime({ offset: false });

/** Upload links and private download links are valid this long (D20). */
export const SIGNED_LINK_TTL_SECONDS = 15 * 60;

export const signedUploadSchema = z.strictObject({
  url: z.url(),
  method: z.literal('PUT'),
  /** Send exactly these headers with the PUT (at least Content-Type). */
  headers: z.record(z.string(), z.string()),
  expiresAt: isoDate,
});
export type SignedUpload = z.infer<typeof signedUploadSchema>;

export const signedDownloadSchema = z.strictObject({
  url: z.url(),
  /** The name the browser saves the file as. */
  fileName: z.string(),
  expiresAt: isoDate,
});
export type SignedDownload = z.infer<typeof signedDownloadSchema>;

/** One accepted file type: the content type the browser declares, its extensions and size limit. */
export interface FileTypeRule {
  readonly contentType: string;
  /** Lower case, with the dot. */
  readonly extensions: readonly string[];
  readonly maxBytes: number;
}

const MB = 1024 * 1024;

/** Brochure upload (Week 2 plan day 9): PDF, DOCX or TXT up to 10 MB. */
export const BROCHURE_FILE_TYPES: readonly FileTypeRule[] = Object.freeze([
  { contentType: 'application/pdf', extensions: ['.pdf'], maxBytes: 10 * MB },
  {
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extensions: ['.docx'],
    maxBytes: 10 * MB,
  },
  { contentType: 'text/plain', extensions: ['.txt'], maxBytes: 10 * MB },
]);

/**
 * Contact import (Week 2 plan day 12): CSV or Excel (.xlsx; the old .xls format is not read) up to
 * 20 MB and 50,000 rows. Windows browsers often declare a CSV as `application/vnd.ms-excel`; it is
 * accepted for `.csv` and the file is then read as CSV.
 */
export const CONTACT_IMPORT_FILE_TYPES: readonly FileTypeRule[] = Object.freeze([
  { contentType: 'text/csv', extensions: ['.csv'], maxBytes: 20 * MB },
  { contentType: 'application/vnd.ms-excel', extensions: ['.csv'], maxBytes: 20 * MB },
  {
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extensions: ['.xlsx'],
    maxBytes: 20 * MB,
  },
]);
export const CONTACT_IMPORT_MAX_ROWS = 50_000;

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot).toLowerCase();
}

/**
 * Builds the body schema of "ask for an upload link" for one set of file types: the type must be in
 * the list, the file name's extension must match it, and the size must be within its limit.
 * Errors name the field (`details.issues[].path`: `contentType`, `fileName` or `sizeBytes`).
 */
export function uploadRequestSchema(rules: readonly FileTypeRule[]) {
  return z
    .strictObject({
      /** The user's file name: kept for display only, never part of the storage key. */
      fileName: z.string().trim().min(1).max(255),
      contentType: z.string().min(1).max(127),
      sizeBytes: z.int().min(1),
    })
    .superRefine((body, ctx) => {
      const matching = rules.filter((rule) => rule.contentType === body.contentType);
      if (matching.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['contentType'],
          message: 'This file type is not accepted',
          params: { reason: 'file_type_not_allowed' },
        });
        return;
      }
      const ext = extensionOf(body.fileName);
      const rule = matching.find((candidate) => candidate.extensions.includes(ext));
      if (rule === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['fileName'],
          message: 'The file name does not match its type',
          params: { reason: 'extension_mismatch' },
        });
        return;
      }
      if (body.sizeBytes > rule.maxBytes) {
        ctx.addIssue({
          code: 'custom',
          path: ['sizeBytes'],
          message: `The file is larger than ${String(Math.floor(rule.maxBytes / MB))} MB`,
          params: { reason: 'file_too_large', maxBytes: rule.maxBytes },
        });
      }
    });
}
export type UploadRequest = z.infer<ReturnType<typeof uploadRequestSchema>>;
