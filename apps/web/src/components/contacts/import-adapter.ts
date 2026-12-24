/**
 * Contact import and export: the contract (shared/contact-imports.ts) ↔ the wizard's view model
 * (import-model.ts) and the export dialog. The server reads the file, matches and imports; this
 * only maps shapes and words. Consent wording is the contract's CONSENT_BASIS_OPTIONS (draft until
 * Raja confirms, D19): nothing here copies it.
 */
import {
  CONSENT_BASIS_OPTIONS,
  CONSENT_CHANNELS,
  CONTACT_IMPORT_MATCH_RULE_OPTIONS,
  LEADS_PRESET,
  type ContactFilters,
  type ContactImport,
  type ContactImportMatchRule,
  type ContactExport,
  type ImportFieldId,
  type StartContactImportRequest,
} from '@marketing-os/contracts';
import type { ContactListQuery } from '@/lib/api/endpoints-contacts';
import type { ExportHistoryItem, ExportKind } from './contact-export';
import type { ImportPreviewState } from './import-wizard';
import type {
  ConsentBasisOption,
  ConsentChoice,
  ConsentNotes,
  ImportField,
  ImportMapping,
  ImportPreview,
  ImportReport,
  ImportRun,
  MatchRuleOption,
} from './import-model';

type ImportFailure = NonNullable<ContactImport['failureReason']>;

/** What went wrong, in words a business owner can act on. */
export const IMPORT_FAILURE_MESSAGES: Readonly<Record<ImportFailure, string>> = {
  upload_expired: 'The upload took too long and its link expired.',
  upload_missing: 'The file did not arrive completely.',
  wrong_type: 'This file is not a CSV or Excel (.xlsx) file, whatever its name says.',
  empty_file: 'The file has no rows.',
  no_header_row: 'We could not find a row with the column names. Add one above the contacts.',
  too_many_rows: 'The file has more than 50,000 rows. Split it into smaller files.',
  unreadable: 'The file could not be read. Save it again as CSV (UTF-8) or .xlsx.',
  password_protected: 'The file is protected with a password. Remove the password and try again.',
  import_failed: 'The import stopped because of a problem on our side. Try again in a moment.',
};

export function importFailureMessage(record: ContactImport): string {
  return record.failureReason === null
    ? IMPORT_FAILURE_MESSAGES.import_failed
    : IMPORT_FAILURE_MESSAGES[record.failureReason];
}

/** The consent choices of the wizard, from the contract's options. */
export const IMPORT_CONSENT_BASES: readonly ConsentBasisOption[] = CONSENT_BASIS_OPTIONS.map(
  (option) => ({
    id: option.value,
    label: option.label,
    description: option.description,
    noConsent: !option.allowsMessages,
    needsNote: option.value === 'consented',
  }),
);

export const IMPORT_CONSENT_CHANNELS = CONSENT_CHANNELS;

export const IMPORT_MATCH_RULES: readonly MatchRuleOption[] = CONTACT_IMPORT_MATCH_RULE_OPTIONS.map(
  ({ value, label, description }) => ({
    id: value,
    label,
    description,
  }),
);

export const IMPORT_STATUS_LABELS: Readonly<Record<ContactImport['status'], string>> = {
  uploading: 'Upload not finished',
  reading: 'Reading the file',
  preview_ready: 'Waiting for you to continue',
  importing: 'Importing',
  completed: 'Finished',
  failed: 'Failed',
  cancelled: 'Stopped',
};

/** True while the server is working (poll every 2 seconds, contract). */
export function isImportBusy(record: ContactImport): boolean {
  return record.status === 'reading' || record.status === 'importing';
}

/** Has the import been started (mapping sent)? Then progress and the report apply. */
function wasStarted(record: ContactImport): boolean {
  return record.counts !== null || record.mapping !== null;
}

/** The fields a column can be imported as (the base fields and active custom fields). */
export function toImportFields(record: ContactImport): ImportField[] {
  return (record.preview?.fields ?? []).map((field) => ({
    id: field.id,
    label: field.note === null ? field.label : `${field.label} (${field.note})`,
    identifies: field.identifies,
  }));
}

const ENCODING_NAMES = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16',
  'utf-16be': 'UTF-16',
  'windows-1252': 'Windows-1252',
} as const;
const DELIMITER_NAMES = { ',': 'commas', ';': 'semicolons', '\t': 'tabs' } as const;

/** "Read as CSV (UTF-8, separated by commas). Column names found in row 3." */
function readAs(preview: NonNullable<ContactImport['preview']>): string | undefined {
  const how = preview.csv
    ? `Read as CSV (${ENCODING_NAMES[preview.csv.encoding]}, separated by ${DELIMITER_NAMES[preview.csv.delimiter]}).`
    : preview.sheetName !== null
      ? `Read from the sheet “${preview.sheetName}”.`
      : null;
  const header =
    preview.headerRowNumber !== undefined && preview.headerRowNumber > 1
      ? `Column names found in row ${String(preview.headerRowNumber)}; the rows above it are skipped.`
      : null;
  return [how, header].filter((part) => part !== null).join(' ') || undefined;
}

function toReport(counts: NonNullable<ContactImport['counts']>): ImportReport {
  return {
    totalRows: counts.totalRows,
    created: counts.created,
    updated: counts.updated,
    failed: counts.failed,
    duplicates: counts.duplicates,
    skipped: counts.skipped,
  };
}

function toWizardPreview(record: ContactImport): ImportPreview | null {
  const preview = record.preview;
  if (preview === null) return null;
  return {
    fileName: record.fileName,
    columns: preview.columns,
    rows: preview.rows,
    totalRows: preview.totalRows,
    suggestedMapping: Object.fromEntries(
      preview.suggestedMapping.map((entry) => [entry.column, entry.field]),
    ),
    suggestionNotes: Object.fromEntries(
      preview.suggestedMapping
        .filter((entry) => entry.field !== null)
        .map((entry) => [
          entry.column,
          {
            unsure: entry.confidence === 'medium' || entry.confidence === 'low',
            reason: entry.reason ?? null,
          },
        ]),
    ),
    readAs: readAs(preview),
  };
}

/** What the wizard shows before the import starts. */
export function toPreviewState(record: ContactImport | null): ImportPreviewState {
  if (record === null || wasStarted(record)) return { status: 'none' };
  switch (record.status) {
    case 'reading':
      return { status: 'reading', fileName: record.fileName };
    case 'preview_ready': {
      const preview = toWizardPreview(record);
      return preview === null ? { status: 'none' } : { status: 'ready', preview };
    }
    case 'failed':
      return { status: 'failed', message: importFailureMessage(record) };
    default:
      return { status: 'none' };
  }
}

/** Progress and the report, once the import has started. Counts are the server's, never estimated. */
export function toImportRun(record: ContactImport | null): ImportRun {
  if (record === null || !wasStarted(record)) return { status: 'idle' };
  const counts = record.counts;
  switch (record.status) {
    case 'importing':
      return {
        status: 'running',
        state: 'running',
        processedRows: counts?.processedRows ?? null,
        totalRows: counts?.totalRows,
        stopping: record.cancelRequested ?? false,
      };
    case 'completed':
      return counts === null
        ? { status: 'failed', message: IMPORT_FAILURE_MESSAGES.import_failed }
        : { status: 'completed', report: toReport(counts) };
    case 'cancelled':
      return {
        status: 'stopped',
        report: counts === null ? null : toReport(counts),
        message:
          counts === null
            ? 'The import was cancelled.'
            : `The import was stopped after ${String(counts.processedRows)} rows. Contacts already imported are kept.`,
      };
    case 'failed':
      return {
        status: 'failed',
        message:
          counts !== null && counts.processedRows > 0
            ? `${importFailureMessage(record)} The first ${String(counts.processedRows)} rows were handled; those contacts are kept.`
            : importFailureMessage(record),
        report: counts !== null && counts.processedRows > 0 ? toReport(counts) : null,
      };
    default:
      return { status: 'idle' };
  }
}

/**
 * The start body: every column once (`null` skips it), only field IDs the server offered, and the
 * consent basis per channel with the note for `consented`. The server validates again.
 */
export function toStartImportBody(
  record: ContactImport,
  mapping: ImportMapping,
  consent: ConsentChoice,
  notes: ConsentNotes,
  matchRule?: ContactImportMatchRule,
): StartContactImportRequest {
  const offered = new Map<string, ImportFieldId>(
    (record.preview?.fields ?? []).map((field) => [field.id, field.id]),
  );
  const columns = record.preview?.columns ?? [];
  const consentFor = (channel: (typeof CONSENT_CHANNELS)[number]) => {
    const basis = CONSENT_BASIS_OPTIONS.find((option) => option.value === consent[channel]);
    // The wizard only continues once every channel has a basis; `unknown` is the safe fallback.
    const value = basis?.value ?? 'unknown';
    const note = notes[channel]?.trim();
    return value === 'consented' && note ? { basis: value, note } : { basis: value };
  };
  return {
    mapping: columns.map((column) => {
      const chosen = mapping[column.index] ?? null;
      return {
        column: column.index,
        field: chosen === null ? null : (offered.get(chosen) ?? null),
      };
    }),
    consent: { whatsapp: consentFor('whatsapp'), email: consentFor('email') },
    ...(matchRule !== undefined ? { matchRule } : {}),
  };
}

/**
 * The export body: the list's current filters (without paging); "Leads only" narrows to the open
 * leads of LEADS_PRESET (within any lead statuses already chosen). Null when nothing can match (the
 * lead statuses chosen hold no open lead): never send an empty list, which could read as "all".
 */
export function toExportFilters(query: ContactListQuery, kind: ExportKind): ContactFilters | null {
  const filters: ContactFilters = {};
  if (query.q !== undefined) filters.q = query.q;
  if (query.tag?.length) filters.tag = [...query.tag];
  if (query.source?.length) filters.source = [...query.source];
  if (query.leadStatus?.length) filters.leadStatus = [...query.leadStatus];
  if (query.city !== undefined) filters.city = query.city;
  if (query.createdFrom !== undefined) filters.createdFrom = query.createdFrom;
  if (query.createdTo !== undefined) filters.createdTo = query.createdTo;
  if (kind === 'leads') {
    const open = LEADS_PRESET.leadStatus ?? [];
    filters.leadStatus = filters.leadStatus
      ? filters.leadStatus.filter((status) => open.includes(status))
      : [...open];
    if (filters.leadStatus.length === 0) return null;
  }
  return filters;
}

/** "2 filters applied", or null for the whole list. */
export function exportFilterSummary(filters: ContactFilters): string | null {
  const count = Object.values(filters).filter(
    (value) => value !== undefined && (!Array.isArray(value) || value.length > 0),
  ).length;
  if (count === 0) return null;
  return count === 1 ? '1 filter applied' : `${String(count)} filters applied`;
}

export function toExportHistoryItem(item: ContactExport, now: Date): ExportHistoryItem {
  const kept = item.fileExpiresAt !== null && Date.parse(item.fileExpiresAt) > now.getTime();
  return {
    id: item.id,
    createdAt: item.createdAt,
    rowCount: item.rowCount,
    status:
      item.status === 'failed'
        ? 'failed'
        : item.status !== 'completed'
          ? 'running'
          : kept
            ? 'ready'
            : 'deleted',
  };
}

export type ExportFailure = NonNullable<ContactExport['failureReason']>;

export const EXPORT_FAILURE_MESSAGES: Readonly<Record<ExportFailure, string>> = {
  too_many_rows: 'More than 100,000 contacts match. Narrow the filters and export again.',
  export_failed: 'The export failed because of a problem on our side. Try again in a moment.',
};
