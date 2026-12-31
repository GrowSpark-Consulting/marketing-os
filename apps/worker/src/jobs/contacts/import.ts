/**
 * Handlers of the contact import jobs (packages/queue jobs/contacts-io.ts; Week 2 plan day 12; D19,
 * D24).
 *
 * Preview (`reading` → `preview_ready`): reads the file (import-file.ts), finds the header row, keeps
 * 20 rows and suggests a mapping: rules first (import-mapping.ts), then, when the light AI task was
 * admitted, AI for the columns still unmapped (headers and at most 5 sample rows). Any AI error leaves
 * the rules' answer: an import never waits on AI.
 *
 * Run (`importing` → `completed` | `cancelled` | `failed`): reads the file again and imports the
 * rows after `processed_rows` in batches of 500 (import-batch.ts). A cancel asked meanwhile stops
 * before the next batch. At the end the error report is written to the private bucket, the report
 * lines leave the database, the 20 preview rows are cleared, and the files are scheduled for
 * deletion 7 days later. Imported contacts never count as new leads: no lead.received.
 *
 * Clean-up: `upload` (an hour after the link) fails an upload never completed; `files` deletes the
 * uploaded file and the error report.
 */
import {
  CONTACT_IMPORT_MAX_ROWS,
  CONTACT_IMPORT_ROW_ISSUES,
  type ContactImportMatchRule,
  type ImportFieldId,
  type ImportSuggestion,
} from '@marketing-os/contracts';
import {
  businessFacts,
  choicesOf,
  CsvBuilder,
  localDayLabel,
  recordActivity,
  type ExecutionContext,
} from '@marketing-os/core';
import type { Ai, ImportMappingField } from '@marketing-os/ai';
import { currencyDigits, suggestImportMapping } from '@marketing-os/ai';
import type { JsonInput } from '../brain/rows.js';
import {
  CONTACT_IMPORT_FILES_KEPT_MS,
  contactImportCleanupJob,
  contactImportPreviewJob,
  contactImportRunJob,
  defineJob,
  scheduleTask,
  type ContactImportRunResult,
} from '@marketing-os/queue';
import { assertKeyInBusiness, type Storage } from '@marketing-os/storage';
import { BatchAlreadyWrittenError, writeImportBatch, type ConsentPlan } from './import-batch.js';
import {
  readImportFile,
  cellToText,
  type ImportReadFailure,
  type SheetRead,
} from './import-file.js';
import {
  columnSamples,
  findHeaderRow,
  sheetColumns,
  suggestByRules,
  type CustomFieldInfo,
  type SheetColumns,
} from './import-mapping.js';
import { convertRow, type RowContext } from './import-values.js';

export const IMPORT_BATCH_SIZE = 500;
const PREVIEW_ROWS = 20;
const AI_SAMPLE_ROWS = 5;

export interface ContactImportDependencies {
  storage: Pick<Storage, 'read' | 'write' | 'deleteObject'>;
  ai: Pick<Ai, 'generateJson'>;
  now?: () => Date;
  /** Tests: called after each committed batch (a throw simulates a crash mid-import). */
  afterBatch?: (processedRows: number) => Promise<void> | void;
  batchSize?: number;
}

type FailureReason = ImportReadFailure | 'no_header_row' | 'import_failed';

const entity = (id: string) => ({ type: 'contact_import', id });

async function customFields(ctx: ExecutionContext): Promise<CustomFieldInfo[]> {
  const rows = await ctx.db.contactCustomField.findMany({
    where: { archivedAt: null },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    type: row.type,
    choices: choicesOf(row),
  }));
}

async function failImport(
  ctx: ExecutionContext,
  importId: string,
  from: 'reading' | 'importing' | 'uploading',
  reason: FailureReason | 'upload_expired',
  now: Date,
): Promise<boolean> {
  return ctx.db.$transaction(async (tx) => {
    const updated = await tx.contactImport.updateMany({
      where: { id: importId, status: from },
      data: { status: 'failed', failureReason: reason, finishedAt: now, jobId: null },
    });
    if (updated.count === 0) return false;
    await recordActivity('contacts.import_failed', entity(importId), null, { reason }, tx);
    if (from !== 'uploading') {
      await scheduleTask(
        tx,
        contactImportCleanupJob,
        {
          businessId: ctx.requireBusinessId(),
          correlationId: ctx.correlationId,
          importId,
          stage: 'files',
        },
        {
          runAt: new Date(now.getTime() + CONTACT_IMPORT_FILES_KEPT_MS),
          module: 'contacts',
          title: 'Delete an import file',
        },
      );
    }
    return true;
  });
}

/** Reads and checks the sheet; the shape the preview stored must still hold for a run. */
async function loadSheet(
  deps: ContactImportDependencies,
  ctx: ExecutionContext,
  row: { storageKey: string; contentType: string },
): Promise<SheetRead | { ok: false; reason: ImportReadFailure }> {
  const bytes = await deps.storage.read(
    assertKeyInBusiness(row.storageKey, ctx.requireBusinessId()),
  );
  return readImportFile(bytes, row.contentType);
}

function fieldHint(field: CustomFieldInfo): string {
  if (field.type === 'single_choice') {
    return `one of: ${field.choices
      .slice(0, 10)
      .map((choice) => choice.label)
      .join(', ')}`;
  }
  return field.type;
}

const BASE_AI_FIELDS: readonly ImportMappingField[] = [
  { id: 'name', label: 'Full name', hint: 'a person’s name' },
  { id: 'firstName', label: 'First name', hint: 'given name only' },
  { id: 'lastName', label: 'Last name', hint: 'surname only' },
  { id: 'phone', label: 'Phone', hint: 'mobile or WhatsApp number' },
  { id: 'email', label: 'Email', hint: 'email address' },
  { id: 'city', label: 'City', hint: 'city or town' },
  { id: 'tags', label: 'Tags', hint: 'labels, comma-separated' },
  { id: 'leadStatus', label: 'Lead status', hint: 'new, contacted, customer or lost' },
  { id: 'customerValue', label: 'Customer value', hint: 'an amount of money' },
];

async function aiSuggestions(
  deps: ContactImportDependencies,
  columns: SheetColumns,
  suggestions: ImportSuggestion[],
  fields: readonly CustomFieldInfo[],
  jobId: string,
  logger: { warn: (obj: object, msg: string) => void },
): Promise<void> {
  const open = suggestions.filter((s) => s.field === null);
  if (open.length === 0) return;
  const used = new Set(suggestions.flatMap((s) => (s.field === null ? [] : [s.field])));
  const available = [
    ...BASE_AI_FIELDS,
    ...fields.map((field) => ({
      id: `custom:${field.id}`,
      label: field.label,
      hint: fieldHint(field),
    })),
  ].filter((field) => !used.has(field.id as ImportFieldId));
  if (available.length === 0) return;
  const sample = { ...columns, dataRows: columns.dataRows.slice(0, AI_SAMPLE_ROWS) };
  try {
    const answer = await suggestImportMapping(deps.ai, {
      columns: open.map((s) => ({
        index: s.column,
        header: columns.headers[s.column] ?? '',
        samples: columnSamples(sample, s.column, AI_SAMPLE_ROWS),
      })),
      fields: available,
      jobId,
    });
    for (const item of answer) {
      const target = suggestions[item.column];
      if (target === undefined || target.field !== null) continue;
      Object.assign(target, {
        field: item.field as ImportFieldId,
        confidence: item.confidence,
        reason: item.reason,
        source: 'ai',
      });
    }
  } catch (error) {
    // Paused, over the allowance, rate limited or down: the rules' suggestions stand.
    logger.warn(
      { err: error instanceof Error ? error.name : 'unknown' },
      'import mapping AI skipped',
    );
  }
}

export function contactImportPreviewHandler(deps: ContactImportDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    contactImportPreviewJob,
    async ({ payload, ctx, willRetry, jobId, logger }) => {
      const row = await ctx.db.contactImport.findFirst({ where: { id: payload.importId } });
      if (row?.status !== 'reading') return { outcome: 'skipped' as const };
      let read;
      try {
        read = await loadSheet(deps, ctx, row);
      } catch (error) {
        if (!willRetry(error)) await failImport(ctx, row.id, 'reading', 'unreadable', now());
        throw error;
      }
      if (!read.ok) {
        await failImport(ctx, row.id, 'reading', read.reason, now());
        return { outcome: 'failed' as const, reason: read.reason };
      }
      const facts = await businessFacts(ctx.db);
      const fields = await customFields(ctx);
      const headerIndex = findHeaderRow(read.rows, fields);
      if (headerIndex === null) {
        await failImport(ctx, row.id, 'reading', 'no_header_row', now());
        return { outcome: 'failed' as const, reason: 'no_header_row' };
      }
      const columns = sheetColumns(read.rows, headerIndex);
      const failure: FailureReason | null =
        columns.dataRows.length === 0
          ? 'empty_file'
          : columns.dataRows.length > CONTACT_IMPORT_MAX_ROWS
            ? 'too_many_rows'
            : null;
      if (failure !== null) {
        await failImport(ctx, row.id, 'reading', failure, now());
        return { outcome: 'failed' as const, reason: failure };
      }
      const suggestions = suggestByRules(columns, fields, facts.country);
      if (row.aiMappingAllowed)
        await aiSuggestions(deps, columns, suggestions, fields, jobId, logger);

      const width = columns.headers.length;
      const preview = {
        sheetName: read.sheetName,
        columns: columns.headers.map((header, index) => ({ index, header })),
        rows: columns.dataRows
          .slice(0, PREVIEW_ROWS)
          .map((r) =>
            Array.from({ length: width }, (_, i) => cellToText(r.cells[i]).slice(0, 500)),
          ),
        totalRows: columns.dataRows.length,
        suggestedMapping: suggestions,
        headerRowNumber: headerIndex + 1,
        csv: read.csv,
      };
      const done = await ctx.db.contactImport.updateMany({
        where: { id: row.id, status: 'reading' },
        data: {
          status: 'preview_ready',
          preview: preview as unknown as JsonInput,
          headerRowIndex: headerIndex,
          totalRows: columns.dataRows.length,
          jobId: null,
        },
      });
      return {
        outcome: done.count === 0 ? ('skipped' as const) : ('preview_ready' as const),
        rows: preview.totalRows,
      };
    },
    ({ payload, ctx }) => failImport(ctx, payload.importId, 'reading', 'unreadable', now()),
  );
}

// ---- Run ----------------------------------------------------------------------------------------------

interface StoredMapping {
  column: number;
  field: ImportFieldId | null;
}

async function writeErrorReport(
  deps: ContactImportDependencies,
  ctx: ExecutionContext,
  importId: string,
): Promise<string | null> {
  const issues = await ctx.db.contactImportIssue.findMany({
    where: { importId },
    orderBy: [{ rowNumber: 'asc' }, { id: 'asc' }],
  });
  if (issues.length === 0) return null;
  const csv = new CsvBuilder().row(['Row', 'Column', 'Value', 'Reason']);
  for (const issue of issues) {
    csv.row([
      String(issue.rowNumber),
      issue.column ?? '',
      issue.value ?? '',
      (CONTACT_IMPORT_ROW_ISSUES as Record<string, string | undefined>)[issue.code] ?? issue.code,
    ]);
  }
  return deps.storage.write(
    {
      area: 'import-reports',
      objectId: importId,
      name: 'errors.csv',
      contentType: 'text/csv; charset=utf-8',
    },
    csv.toBytes(),
  );
}

/** All 50,000 rows are in by now: a stalled disk should not turn that into a failed import. */
const FINISH_LIMITS = { maxWait: 10_000, timeout: 120_000 };

async function finishImport(
  deps: ContactImportDependencies,
  ctx: ExecutionContext,
  importId: string,
  status: 'completed' | 'cancelled' | 'failed',
  now: Date,
): Promise<void> {
  const reportKey = await writeErrorReport(deps, ctx, importId);
  await ctx.db.$transaction(async (tx) => {
    const row = await tx.contactImport.findFirst({ where: { id: importId } });
    if (row === null) return;
    const preview = (row.preview ?? {}) as Record<string, unknown>;
    await tx.contactImport.update({
      where: { id: importId },
      data: {
        status,
        ...(status === 'failed' ? { failureReason: 'import_failed' } : {}),
        finishedAt: now,
        jobId: null,
        errorReportKey: reportKey,
        // The 20 sample rows hold personal data: not kept once the import ends.
        preview: { ...preview, rows: [] } as JsonInput,
      },
    });
    await tx.contactImportIssue.deleteMany({ where: { importId } });
    const counts = {
      totalRows: row.totalRows,
      processedRows: row.processedRows,
      created: row.createdCount,
      updated: row.updatedCount,
      skipped: row.skippedCount,
      duplicates: row.duplicateCount,
      failed: row.failedCount,
      notes: row.noteCount,
    };
    const action =
      status === 'completed'
        ? 'contacts.import_completed'
        : status === 'cancelled'
          ? 'contacts.import_cancelled'
          : 'contacts.import_failed';
    await recordActivity(
      action,
      entity(importId),
      null,
      status === 'failed' ? { reason: 'import_failed', ...counts } : counts,
      tx,
    );
    await scheduleTask(
      tx,
      contactImportCleanupJob,
      {
        businessId: ctx.requireBusinessId(),
        correlationId: ctx.correlationId,
        importId,
        stage: 'files',
      },
      {
        runAt: new Date(now.getTime() + CONTACT_IMPORT_FILES_KEPT_MS),
        module: 'contacts',
        title: 'Delete an import file',
      },
    );
  }, FINISH_LIMITS);
}

export function contactImportRunHandler(deps: ContactImportDependencies) {
  const now = deps.now ?? (() => new Date());
  const batchSize = deps.batchSize ?? IMPORT_BATCH_SIZE;
  return defineJob(
    contactImportRunJob,
    async ({ payload, ctx, willRetry }): Promise<ContactImportRunResult> => {
      let row = await ctx.db.contactImport.findFirst({ where: { id: payload.importId } });
      if (row?.status !== 'importing') {
        return { outcome: 'skipped', processedRows: row?.processedRows ?? 0 };
      }
      const importId = row.id;
      try {
        const read = await loadSheet(deps, ctx, row);
        if (!read.ok || row.headerRowIndex === null)
          throw new Error('The file no longer reads as previewed');
        const columns = sheetColumns(read.rows, row.headerRowIndex);
        if (columns.dataRows.length !== row.totalRows)
          throw new Error('Row count changed since the preview');

        const facts = await businessFacts(ctx.db);
        const fields = new Map((await customFields(ctx)).map((field) => [field.id, field]));
        const mapping = (row.mapping ?? []) as unknown as StoredMapping[];
        const plan: RowContext['plan'] = mapping.flatMap((entry) => {
          if (entry.field === null) return [];
          if (entry.field.startsWith('custom:') && !fields.has(entry.field.slice(7))) return [];
          return [
            {
              column: entry.column,
              field: entry.field,
              header: columns.headers[entry.column] ?? '',
            },
          ];
        });
        const rowContext: RowContext = {
          country: facts.country,
          currency: facts.currency,
          currencyDigits: currencyDigits(facts.currency) ?? 2,
          fields,
          plan,
        };
        const consent = row.consent as unknown as ConsentPlan;
        const matchRule: ContactImportMatchRule = row.matchRule ?? 'fill_empty';
        const importTagName =
          row.importTagName ?? `Import ${localDayLabel(row.createdAt, facts.timezone)}`;

        while (row.processedRows < row.totalRows) {
          if (row.cancelRequestedAt !== null) {
            await finishImport(deps, ctx, importId, 'cancelled', now());
            return { outcome: 'cancelled', processedRows: row.processedRows };
          }
          const start = row.processedRows;
          const records = columns.dataRows
            .slice(start, start + batchSize)
            .map((r) => convertRow(r.rowNumber, r.cells, rowContext));
          try {
            await writeImportBatch({
              importId,
              fileName: row.fileName,
              start,
              records,
              matchRule,
              consent,
              importTagName,
              currency: facts.currency,
              now: now(),
            });
          } catch (error) {
            if (!(error instanceof BatchAlreadyWrittenError)) throw error;
          }
          const written = await ctx.db.contactImport.findFirst({ where: { id: importId } });
          await deps.afterBatch?.(written?.processedRows ?? start);
          // Read again after the batch: a cancel asked meanwhile stops before the next one.
          const next = await ctx.db.contactImport.findFirst({ where: { id: importId } });
          if (next?.status !== 'importing') {
            return { outcome: 'skipped', processedRows: next?.processedRows ?? start };
          }
          row = next;
        }
        await finishImport(deps, ctx, importId, 'completed', now());
        return { outcome: 'completed', processedRows: row.processedRows };
      } catch (error) {
        if (!willRetry(error)) {
          await finishImport(deps, ctx, importId, 'failed', now());
        }
        throw error;
      }
    },
    async ({ payload, ctx }) => {
      const where = { id: payload.importId, status: 'importing' as const };
      if ((await ctx.db.contactImport.count({ where })) === 0) return;
      await finishImport(deps, ctx, payload.importId, 'failed', now());
    },
  );
}

// ---- Clean-up -------------------------------------------------------------------------------------------

export function contactImportCleanupHandler(
  deps: Pick<ContactImportDependencies, 'storage' | 'now'>,
) {
  const now = deps.now ?? (() => new Date());
  return defineJob(contactImportCleanupJob, async ({ payload, ctx }) => {
    const row = await ctx.db.contactImport.findFirst({ where: { id: payload.importId } });
    if (row === null) return { outcome: 'gone' as const };
    if (payload.stage === 'upload') {
      const expired =
        row.status === 'uploading'
          ? await failImport(ctx, row.id, 'uploading', 'upload_expired', now())
          : row.status === 'failed' && row.failureReason === 'upload_expired';
      if (!expired) return { outcome: 'kept' as const };
      await deps.storage.deleteObject('imports', row.id);
      return { outcome: 'expired' as const };
    }
    if (row.finishedAt === null || row.filesDeletedAt !== null) return { outcome: 'kept' as const };
    if (row.finishedAt.getTime() + CONTACT_IMPORT_FILES_KEPT_MS > now().getTime() + 60_000) {
      return { outcome: 'kept' as const };
    }
    await deps.storage.deleteObject('imports', row.id);
    await deps.storage.deleteObject('import-reports', row.id);
    await ctx.db.contactImport.update({
      where: { id: row.id },
      data: { filesDeletedAt: now(), errorReportKey: null },
    });
    return { outcome: 'deleted' as const };
  });
}
