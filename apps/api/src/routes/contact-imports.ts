/**
 * Contact import (Week 2 plan day 12; contracts shared/contact-imports.ts; D19, D20, D24):
 *   POST …/contacts/imports                              (drafts.write, Idempotency-Key) 201 { import, upload }
 *   GET  …/contacts/imports                              (any member) newest first, preview null
 *   GET  …/contacts/imports/{importId}                   (any member)
 *   POST …/contacts/imports/{importId}/complete          (drafts.write, Idempotency-Key) 202: preview job
 *   POST …/contacts/imports/{importId}/start             (drafts.write, Idempotency-Key) 202: import job
 *   POST …/contacts/imports/{importId}/cancel            (drafts.write, Idempotency-Key)
 *   POST …/contacts/imports/{importId}/error-report-link (drafts.write) 15-minute signed link
 *
 * - The storage key is chosen here (`businesses/{businessId}/imports/{importId}/original.csv|xlsx`)
 *   and never returned (D20). Storage down or not configured: 503 before any row exists.
 * - Complete admits the light AI mapping task (allowance, rate limit, AI paused); when refused the
 *   preview uses the header and value rules only. It never fails the request.
 * - Activity entries hold IDs, counts, types and sizes: never the file name or personal data (D24).
 */
import {
  CONSENT_CHANNELS,
  CONTACT_IMPORT_BASE_FIELDS,
  CONTACT_IMPORT_FILE_TYPES,
  contactImportListSchema,
  contactImportSchema,
  createContactImportRequestSchema,
  createContactImportResponseSchema,
  importPreviewSchema,
  listContactImportsQuerySchema,
  signedDownloadSchema,
  startContactImportRequestSchema,
  type ContactImport as ContactImportResponse,
  type ImportPreview,
} from '@marketing-os/contracts';
import { randomUUIDv7 } from 'node:crypto';
import { CONTACT_IMPORT_MAPPING_AI_TASK } from '@marketing-os/ai';
import {
  ConflictError,
  getContext,
  localDayLabel,
  NotFoundError,
  recordActivity,
  type ValidationError,
} from '@marketing-os/core';
import type { ContactImport } from '@marketing-os/db';
import {
  CONTACT_IMPORT_UPLOAD_EXPIRY_MS,
  contactImportCleanupJob,
  contactImportPreviewJob,
  contactImportRunJob,
  enqueueInTransaction,
  scheduleTask,
} from '@marketing-os/queue';
import { assertKeyInBusiness } from '@marketing-os/storage';
import type { Request, RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import { businessFacts, invalid, isUuid } from '../services/contacts.js';
import type { RouteDependencies } from './deps.js';

type ImportParams = { importId: string };

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const entity = (id: string) => ({ type: 'contact_import', id });

const BASE_FIELD_INFO: Record<
  (typeof CONTACT_IMPORT_BASE_FIELDS)[number],
  { label: string; identifies: boolean; note: string | null }
> = {
  name: { label: 'Name', identifies: false, note: null },
  phone: { label: 'Phone', identifies: true, note: 'With or without the country code' },
  email: { label: 'Email', identifies: true, note: null },
  city: { label: 'City', identifies: false, note: null },
  tags: { label: 'Tags', identifies: false, note: 'One cell, comma-separated' },
  firstName: { label: 'First name', identifies: false, note: 'Joined with the last name' },
  lastName: { label: 'Last name', identifies: false, note: 'Joined with the first name' },
  leadStatus: {
    label: 'Lead status',
    identifies: false,
    note: 'New, Contacted, Customer or Lost (words like "won" are understood)',
  },
  customerValue: {
    label: 'Customer value',
    identifies: false,
    note: 'In your business currency; kept for customers only',
  },
};

function importIdOf(req: Request<ImportParams>): string {
  const id = req.params.importId;
  if (!isUuid(id)) throw new NotFoundError();
  return id.toLowerCase();
}

function invalidState(message: string): ConflictError {
  return new ConflictError(message, { details: { reason: 'invalid_state' } });
}

async function findImport(id: string): Promise<ContactImport> {
  const row = await getContext().db.contactImport.findFirst({ where: { id } });
  if (row === null) throw new NotFoundError();
  return row;
}

async function importFields(): Promise<ImportPreview['fields']> {
  const custom = await getContext().db.contactCustomField.findMany({
    where: { archivedAt: null },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: { id: true, label: true, type: true },
  });
  return [
    ...CONTACT_IMPORT_BASE_FIELDS.map((id) => ({ id, ...BASE_FIELD_INFO[id] })),
    ...custom.map((field) => ({
      id: `custom:${field.id}` as const,
      label: field.label,
      identifies: false,
      note:
        field.type === 'date'
          ? 'A date (19/12/2026 is read day first)'
          : field.type === 'single_choice'
            ? 'One of the field’s choices'
            : null,
    })),
  ];
}

const STARTED = new Set(['importing', 'completed', 'cancelled']);

async function toImport(
  row: ContactImport,
  withPreview: boolean,
  fields?: ImportPreview['fields'],
): Promise<ContactImportResponse> {
  let preview: ImportPreview | null = null;
  if (
    withPreview &&
    row.preview !== null &&
    row.status !== 'uploading' &&
    row.status !== 'reading'
  ) {
    const parsed = importPreviewSchema.safeParse({
      ...(row.preview as object),
      fields: fields ?? (await importFields()),
    });
    preview = parsed.success ? parsed.data : null;
  }
  const started = STARTED.has(row.status) || row.startedAt !== null;
  const consent = row.consent as Record<string, { basis: string; note: string | null }> | null;
  return {
    id: row.id,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    status: row.status,
    failureReason: (row.failureReason as ContactImportResponse['failureReason']) ?? null,
    preview,
    mapping: (row.mapping as ContactImportResponse['mapping']) ?? null,
    consent:
      consent === null
        ? null
        : (Object.fromEntries(
            CONSENT_CHANNELS.map((channel) => [
              channel,
              { basis: consent[channel]?.basis ?? 'unknown', note: consent[channel]?.note ?? null },
            ]),
          ) as ContactImportResponse['consent']),
    counts: started
      ? {
          totalRows: row.totalRows,
          processedRows: row.processedRows,
          created: row.createdCount,
          updated: row.updatedCount,
          duplicates: row.duplicateCount,
          failed: row.failedCount,
          skipped: row.skippedCount,
        }
      : null,
    hasErrorReport: row.errorReportKey !== null && row.filesDeletedAt === null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    matchRule: row.matchRule,
    importTag: row.importTagName,
    cancelRequested: row.cancelRequestedAt !== null,
    progressPercent:
      row.status === 'importing' && row.totalRows > 0
        ? Math.min(100, Math.floor((row.processedRows / row.totalRows) * 100))
        : null,
  };
}

function jobPayloadBase() {
  const ctx = getContext();
  return {
    businessId: ctx.requireBusinessId(),
    correlationId: ctx.correlationId,
    ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
  };
}

// ---- Create, list, read ----------------------------------------------------------------------------

export function createContactImportHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(createContactImportRequestSchema, req.body);
    const ctx = getContext();
    const id = randomUUIDv7();
    const { key, upload } = await deps.storage.createUpload({
      area: 'imports',
      objectId: id,
      name: input.contentType === XLSX_TYPE ? 'original.xlsx' : 'original.csv',
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      allowed: CONTACT_IMPORT_FILE_TYPES,
    });
    const row = await ctx.db.$transaction(async (tx) => {
      const created = await tx.contactImport.create({
        data: {
          id,
          businessId: ctx.requireBusinessId(),
          fileName: input.fileName,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
          storageKey: key,
          createdByUserId: ctx.userId ?? null,
        },
      });
      await scheduleTask(
        tx,
        contactImportCleanupJob,
        { ...jobPayloadBase(), importId: id, stage: 'upload' },
        {
          runAt: new Date(deps.now().getTime() + CONTACT_IMPORT_UPLOAD_EXPIRY_MS),
          module: 'contacts',
          title: 'Remove an unfinished contact import upload',
        },
      );
      await recordActivity(
        'contacts.import_created',
        entity(id),
        null,
        { contentType: input.contentType, sizeBytes: input.sizeBytes },
        tx,
      );
      return created;
    });
    sendJson(
      res,
      createContactImportResponseSchema,
      { import: await toImport(row, false), upload },
      201,
    );
  };
}

export const listContactImportsHandler: RequestHandler = async (req, res) => {
  const query = parseInput(listContactImportsQuerySchema, req.query);
  const rows = await getContext().db.contactImport.findMany({
    where: query.cursor === undefined ? {} : { id: { lt: query.cursor } },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  sendJson(res, contactImportListSchema, {
    data: await Promise.all(page.map((row) => toImport(row, false))),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  });
};

export const getContactImportHandler: RequestHandler<ImportParams> = async (req, res) => {
  sendJson(res, contactImportSchema, await toImport(await findImport(importIdOf(req)), true));
};

// ---- Complete ----------------------------------------------------------------------------------------

export function completeContactImportHandler(
  deps: RouteDependencies,
): RequestHandler<ImportParams> {
  return async (req, res) => {
    const id = importIdOf(req);
    const ctx = getContext();
    const row = await findImport(id);
    if (row.status !== 'uploading') {
      throw invalidState('This upload was already completed or has ended.');
    }
    const object = await deps.storage.confirmUpload(
      assertKeyInBusiness(row.storageKey, ctx.requireBusinessId()),
      row.sizeBytes,
    );
    let aiMappingAllowed = false;
    if (object !== null) {
      try {
        await deps.ai.admit({ task: CONTACT_IMPORT_MAPPING_AI_TASK });
        aiMappingAllowed = true;
      } catch {
        // AI paused, over the allowance or rate limited: the rules alone suggest the mapping.
      }
    }
    await ctx.db.$transaction(async (tx) => {
      if (object === null) {
        const failed = await tx.contactImport.updateMany({
          where: { id, status: 'uploading' },
          data: { status: 'failed', failureReason: 'upload_missing', finishedAt: deps.now() },
        });
        if (failed.count === 0)
          throw invalidState('This upload was already completed or has ended.');
        await recordActivity(
          'contacts.import_failed',
          entity(id),
          null,
          { reason: 'upload_missing' },
          tx,
        );
        return;
      }
      const started = await tx.contactImport.updateMany({
        where: { id, status: 'uploading' },
        data: { status: 'reading', aiMappingAllowed },
      });
      if (started.count === 0)
        throw invalidState('This upload was already completed or has ended.');
      const { jobId } = await enqueueInTransaction(tx, contactImportPreviewJob, {
        ...jobPayloadBase(),
        importId: id,
      });
      await tx.contactImport.update({ where: { id }, data: { jobId } });
    });
    sendJson(res, contactImportSchema, await toImport(await findImport(id), true), 202);
  };
}

// ---- Start -------------------------------------------------------------------------------------------

function issue(path: string, code: string, message: string): ValidationError {
  return invalid(path, code, message);
}

export function startContactImportHandler(deps: RouteDependencies): RequestHandler<ImportParams> {
  return async (req, res) => {
    const id = importIdOf(req);
    const body = parseInput(startContactImportRequestSchema, req.body);
    const ctx = getContext();
    const row = await findImport(id);
    if (row.status !== 'preview_ready') {
      throw invalidState('The import can start once the preview is ready.');
    }
    const preview = importPreviewSchema.pick({ columns: true }).safeParse(row.preview);
    const columnCount = preview.success ? preview.data.columns.length : 0;
    const fields = new Set((await importFields()).map((field) => field.id));
    body.mapping.forEach((entry, index) => {
      if (entry.column >= columnCount) {
        throw issue(
          `mapping.${String(index)}.column`,
          'unknown_column',
          'The file has no such column',
        );
      }
      if (entry.field !== null && !fields.has(entry.field)) {
        throw issue(`mapping.${String(index)}.field`, 'unknown_field', 'There is no such field');
      }
    });
    const facts = await businessFacts(ctx.db);
    const now = deps.now();
    const matchRule = body.matchRule ?? 'fill_empty';
    const consent = Object.fromEntries(
      CONSENT_CHANNELS.map((channel) => [
        channel,
        { basis: body.consent[channel].basis, note: body.consent[channel].note ?? null },
      ]),
    );
    await ctx.db.$transaction(async (tx) => {
      const updated = await tx.contactImport.updateMany({
        where: { id, status: 'preview_ready' },
        data: {
          status: 'importing',
          mapping: body.mapping,
          consent,
          matchRule,
          importTagName: `Import ${localDayLabel(now, facts.timezone)}`,
          startedAt: now,
        },
      });
      if (updated.count === 0)
        throw invalidState('The import can start once the preview is ready.');
      const { jobId } = await enqueueInTransaction(tx, contactImportRunJob, {
        ...jobPayloadBase(),
        importId: id,
      });
      await tx.contactImport.update({ where: { id }, data: { jobId } });
      await recordActivity(
        'contacts.import_started',
        entity(id),
        null,
        {
          totalRows: row.totalRows,
          matchRule,
          mappedFields: body.mapping.flatMap((entry) =>
            entry.field === null ? [] : [entry.field],
          ),
          consent: { whatsapp: body.consent.whatsapp.basis, email: body.consent.email.basis },
        },
        tx,
      );
    });
    sendJson(res, contactImportSchema, await toImport(await findImport(id), true), 202);
  };
}

// ---- Cancel ------------------------------------------------------------------------------------------

const BEFORE_START = ['uploading', 'reading', 'preview_ready'] as const;

export function cancelContactImportHandler(deps: RouteDependencies): RequestHandler<ImportParams> {
  return async (req, res) => {
    const id = importIdOf(req);
    const ctx = getContext();
    const row = await findImport(id);
    if ((BEFORE_START as readonly string[]).includes(row.status)) {
      // The file first: storage down is a 503 and the import stays as it was, so a retry finishes it.
      await deps.storage.deleteObject('imports', id);
      await ctx.db.$transaction(async (tx) => {
        const cancelled = await tx.contactImport.updateMany({
          where: { id, status: { in: [...BEFORE_START] } },
          data: {
            status: 'cancelled',
            finishedAt: deps.now(),
            filesDeletedAt: deps.now(),
            jobId: null,
            ...(row.preview === null ? {} : { preview: { ...(row.preview as object), rows: [] } }),
          },
        });
        if (cancelled.count === 0) throw invalidState('This import has already started or ended.');
        await recordActivity(
          'contacts.import_cancelled',
          entity(id),
          null,
          { status: row.status },
          tx,
        );
      });
    } else if (row.status === 'importing') {
      // The job stops after the current batch and logs the counts.
      if (row.cancelRequestedAt === null) {
        await ctx.db.contactImport.updateMany({
          where: { id, status: 'importing', cancelRequestedAt: null },
          data: { cancelRequestedAt: deps.now() },
        });
      }
    } else if (row.status !== 'cancelled') {
      throw invalidState('This import has already ended.');
    }
    sendJson(res, contactImportSchema, await toImport(await findImport(id), true));
  };
}

// ---- Error report ------------------------------------------------------------------------------------

/** "Leads Dec.xlsx" → "Leads Dec - errors.csv". */
function reportName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const base = (dot > 0 ? fileName.slice(0, dot) : fileName).trim() || 'import';
  return `${base.slice(0, 200)} - errors.csv`;
}

export function contactImportErrorReportLinkHandler(
  deps: RouteDependencies,
): RequestHandler<ImportParams> {
  return async (req, res) => {
    const id = importIdOf(req);
    const ctx = getContext();
    const row = await findImport(id);
    if (row.errorReportKey === null || row.filesDeletedAt !== null) {
      throw invalidState('This import has no error report.');
    }
    const link = await deps.storage.createDownload(
      assertKeyInBusiness(row.errorReportKey, ctx.requireBusinessId()),
      { fileName: reportName(row.fileName) },
    );
    await recordActivity('contacts.file_link_created', entity(id), null, { file: 'error_report' });
    sendJson(res, signedDownloadSchema, link);
  };
}
