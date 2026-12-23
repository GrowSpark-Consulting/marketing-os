/**
 * Contact export (Week 2 plan day 12; V1 plan 9.2; contracts shared/contact-imports.ts; D19, D24).
 * Every route needs `contacts.export` (Owner, Admin):
 *   POST …/contacts/exports                     contactFiltersSchema (Idempotency-Key) 202: queues the CSV
 *   GET  …/contacts/exports                     newest first
 *   GET  …/contacts/exports/{exportId}          poll while queued or running
 *   POST …/contacts/exports/{exportId}/link     a 15-minute signed download link (while the file exists, 24 h)
 *
 * - Storage not configured or down: 503 before anything is queued (the create probes the export's
 *   own future key).
 * - Logged with the filters (names, IDs and statuses; the search text only as `hasSearch`) and, by the
 *   job, the row count. Never personal data.
 */
import {
  contactExportListSchema,
  contactExportSchema,
  contactFiltersSchema,
  listContactExportsQuerySchema,
  signedDownloadSchema,
  type ContactExport as ContactExportResponse,
  type ContactFilters,
} from '@marketing-os/contracts';
import { randomUUIDv7 } from 'node:crypto';
import { ConflictError, getContext, NotFoundError, recordActivity } from '@marketing-os/core';
import type { ContactExport } from '@marketing-os/db';
import { contactExportRunJob, enqueueInTransaction } from '@marketing-os/queue';
import { buildObjectKey } from '@marketing-os/storage';
import type { Request, RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import { isUuid } from '../services/contacts.js';
import { ownStorageKey } from '../services/storage-keys.js';
import type { RouteDependencies } from './deps.js';

type ExportParams = { exportId: string };

const entity = (id: string) => ({ type: 'contact_export', id });

function exportIdOf(req: Request<ExportParams>): string {
  const id = req.params.exportId;
  if (!isUuid(id)) throw new NotFoundError();
  return id.toLowerCase();
}

async function findExport(id: string): Promise<ContactExport> {
  const row = await getContext().db.contactExport.findFirst({ where: { id } });
  if (row === null) throw new NotFoundError();
  return row;
}

function toExport(row: ContactExport): ContactExportResponse {
  return {
    id: row.id,
    status: row.status,
    failureReason: (row.failureReason as ContactExportResponse['failureReason']) ?? null,
    jobId: row.status === 'queued' || row.status === 'running' ? row.jobId : null,
    rowCount: row.rowCount,
    fileName: row.fileName,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    fileExpiresAt: row.fileDeletedAt === null ? (row.fileExpiresAt?.toISOString() ?? null) : null,
  };
}

/** What the activity log keeps of the filters: no search text. */
function loggedFilters(filters: ContactFilters): Record<string, string | boolean | string[]> {
  const out: Record<string, string | boolean | string[]> = { hasSearch: filters.q !== undefined };
  if (filters.tag !== undefined) out.tag = filters.tag;
  if (filters.source !== undefined) out.source = filters.source;
  if (filters.leadStatus !== undefined) out.leadStatus = filters.leadStatus;
  if (filters.city !== undefined) out.hasCity = true;
  if (filters.createdFrom !== undefined) out.createdFrom = filters.createdFrom;
  if (filters.createdTo !== undefined) out.createdTo = filters.createdTo;
  return out;
}

export function createContactExportHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const filters = parseInput(contactFiltersSchema, req.body ?? {});
    const ctx = getContext();
    const id = randomUUIDv7();
    // 503 now, not a failed export later, when storage is not configured or down.
    await deps.storage.head(
      buildObjectKey({
        businessId: ctx.requireBusinessId(),
        area: 'exports',
        objectId: id,
        name: 'contacts.csv',
      }),
    );
    await ctx.db.$transaction(async (tx) => {
      await tx.contactExport.create({
        data: {
          id,
          businessId: ctx.requireBusinessId(),
          filters,
          createdByUserId: ctx.userId ?? null,
        },
      });
      const { jobId } = await enqueueInTransaction(tx, contactExportRunJob, {
        businessId: ctx.requireBusinessId(),
        correlationId: ctx.correlationId,
        ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
        exportId: id,
      });
      await tx.contactExport.update({ where: { id }, data: { jobId } });
      await recordActivity(
        'contacts.export_requested',
        entity(id),
        null,
        { filters: loggedFilters(filters) },
        tx,
      );
    });
    sendJson(res, contactExportSchema, toExport(await findExport(id)), 202);
  };
}

export const listContactExportsHandler: RequestHandler = async (req, res) => {
  const query = parseInput(listContactExportsQuerySchema, req.query);
  const rows = await getContext().db.contactExport.findMany({
    where: query.cursor === undefined ? {} : { id: { lt: query.cursor } },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  sendJson(res, contactExportListSchema, {
    data: page.map(toExport),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  });
};

export const getContactExportHandler: RequestHandler<ExportParams> = async (req, res) => {
  sendJson(res, contactExportSchema, toExport(await findExport(exportIdOf(req))));
};

export function contactExportLinkHandler(deps: RouteDependencies): RequestHandler<ExportParams> {
  return async (req, res) => {
    const id = exportIdOf(req);
    const ctx = getContext();
    const row = await findExport(id);
    if (row.status !== 'completed') {
      throw new ConflictError('The export is not ready yet.', {
        details: { reason: 'invalid_state' },
      });
    }
    if (
      row.storageKey === null ||
      row.fileDeletedAt !== null ||
      row.fileExpiresAt === null ||
      row.fileExpiresAt.getTime() <= deps.now().getTime()
    ) {
      throw new ConflictError('This export file has expired: start a new export.', {
        details: { reason: 'export_expired' },
      });
    }
    const link = await deps.storage.createDownload(ownStorageKey(row.storageKey), {
      fileName: row.fileName ?? 'contacts.csv',
    });
    await recordActivity('contacts.file_link_created', entity(id), null, { file: 'export' });
    sendJson(res, signedDownloadSchema, link);
  };
}
