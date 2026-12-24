/**
 * Contact import and export routes (contracts shared/contact-imports.ts; D19, D20). One function
 * per route; every response is checked against the contract's schema.
 *
 * Import: Owner, Admin, Editor (`drafts.write`). Export and its link: `contacts.export` (Owner,
 * Admin). Any member can read an import. Idempotency-Key on create, complete, start, cancel and
 * export (D15).
 */
import {
  contactExportListSchema,
  contactExportSchema,
  contactImportListSchema,
  contactImportSchema,
  createContactImportResponseSchema,
  signedDownloadSchema,
  type ContactFilters,
  type StartContactImportRequest,
  type UploadRequest,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

const contactsPath = (businessId: string) =>
  `/businesses/${encodeURIComponent(businessId)}/contacts`;
const importPath = (businessId: string, importId: string) =>
  `${contactsPath(businessId)}/imports/${encodeURIComponent(importId)}`;
const exportPath = (businessId: string, exportId: string) =>
  `${contactsPath(businessId)}/exports/${encodeURIComponent(exportId)}`;

export function createContactImportEndpoints(getToken: GetToken) {
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

  return {
    /** Creates the import and returns the signed upload link (CSV or XLSX, 20 MB). */
    createContactImport: (businessId: string, body: UploadRequest, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${contactsPath(businessId)}/imports`,
        body,
        schema: createContactImportResponseSchema,
        idempotencyKey,
      }),

    /** The file is uploaded: the preview job starts (status `reading`). */
    completeContactImport: (businessId: string, importId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${importPath(businessId, importId)}/complete`,
        schema: contactImportSchema,
        idempotencyKey,
      }),

    /** Lists recent imports (newest first; `preview` is null). */
    listContactImports: (
      businessId: string,
      query: { cursor?: string | undefined; limit?: number | undefined } = {},
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${contactsPath(businessId)}/imports`,
        query,
        schema: contactImportListSchema,
        ...withSignal(signal),
      }),

    /** Poll every 2 seconds while `reading` or `importing`. */
    getContactImport: (businessId: string, importId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: importPath(businessId, importId),
        schema: contactImportSchema,
        ...withSignal(signal),
      }),

    /** The confirmed mapping and consent basis per channel; the import job starts. */
    startContactImport: (
      businessId: string,
      importId: string,
      body: StartContactImportRequest,
      idempotencyKey: string,
    ) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${importPath(businessId, importId)}/start`,
        body,
        schema: contactImportSchema,
        idempotencyKey,
      }),

    /** Before start, or stops after the current batch. */
    cancelContactImport: (businessId: string, importId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${importPath(businessId, importId)}/cancel`,
        schema: contactImportSchema,
        idempotencyKey,
      }),

    /** A 15-minute link to the error report (row number and reason only). */
    getImportErrorReportLink: (businessId: string, importId: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${importPath(businessId, importId)}/error-report-link`,
        schema: signedDownloadSchema,
      }),

    /** Starts an export of the contacts matching `filters` (empty: everyone). */
    createContactExport: (businessId: string, filters: ContactFilters, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${contactsPath(businessId)}/exports`,
        body: filters,
        schema: contactExportSchema,
        idempotencyKey,
      }),

    /** Lists recent exports (Owner/Admin; newest first). */
    listContactExports: (
      businessId: string,
      query: { cursor?: string | undefined; limit?: number | undefined } = {},
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${contactsPath(businessId)}/exports`,
        query,
        schema: contactExportListSchema,
        ...withSignal(signal),
      }),

    getContactExport: (businessId: string, exportId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: exportPath(businessId, exportId),
        schema: contactExportSchema,
        ...withSignal(signal),
      }),

    /** A 15-minute download link; a new one can be made while the file exists (24 hours). */
    getContactExportLink: (businessId: string, exportId: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${exportPath(businessId, exportId)}/link`,
        schema: signedDownloadSchema,
      }),
  };
}
