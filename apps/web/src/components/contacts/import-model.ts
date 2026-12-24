/**
 * Contact import view model (Week 2, day 12; Week 2 Backend Plan day 12). UI types, NOT the API
 * contract: Developer A owns the import routes and job (contract-requests/contacts-import-export.md).
 * One adapter will map the official preview, mapping and report shapes to these types.
 *
 * The flow the plan describes: signed upload of a CSV or Excel file → a job reads it and returns a
 * 20-row preview with a suggested column mapping → the user confirms the mapping and the consent
 * basis for each channel → the job imports in batches → a report with an error file.
 */
import type { JobState } from '@marketing-os/contracts';
import type { ConsentChannel } from './contact-model';

/** A contact field a column can be mapped to (built-in or custom). The list comes from the server. */
export type ImportField = {
  id: string;
  label: string;
  /** Phone and email: a row needs at least one of these to become a contact. */
  identifies?: boolean | undefined;
};

export type ImportColumn = {
  index: number;
  /** The header from the file ("Mobile no."). */
  header: string;
};

export type SuggestionNote = {
  /** The server is not sure: the member should look at this column. */
  unsure: boolean;
  /** "The column is called “Mobile No”". */
  reason: string | null;
};

/** What a row matching an existing contact does. */
export type MatchRuleOption = { id: string; label: string; description: string };

export type ImportPreview = {
  fileName: string;
  columns: readonly ImportColumn[];
  /** Up to 20 rows, cells in column order. */
  rows: readonly (readonly string[])[];
  /** Rows in the whole file, as counted by the server. */
  totalRows: number;
  /** Suggested field per column index; null means "Do not import". */
  suggestedMapping: Readonly<Record<number, string | null>>;
  /** Why a field was suggested, per column index, in the server's words. */
  suggestionNotes?: Readonly<Record<number, SuggestionNote>> | undefined;
  /** How the file was read ("CSV, UTF-8, comma-separated"), to spot a wrong separator or encoding. */
  readAs?: string | undefined;
};

/** Column index → field ID, or null for "Do not import". */
export type ImportMapping = Readonly<Record<number, string | null>>;

/** One way consent can have been given before the import ("They agreed on our paper form"). */
export type ConsentBasisOption = {
  id: string;
  label: string;
  description?: string | undefined;
  /** The basis means "no consent": imported contacts cannot be messaged on this channel. */
  noConsent?: boolean | undefined;
  /** The user must say how and when they agreed (kept as the consent wording). */
  needsNote?: boolean | undefined;
};

/** Channel → chosen basis ID. Every channel needs an explicit choice: nothing is preselected. */
export type ConsentChoice = Readonly<Partial<Record<ConsentChannel, string>>>;

/** Channel → "how and when they agreed", for bases that need it. */
export type ConsentNotes = Readonly<Partial<Record<ConsentChannel, string>>>;

/** The shortest note the API accepts (contract: 5 to 500 characters, trimmed). */
export const CONSENT_NOTE_MIN = 5;
export const CONSENT_NOTE_MAX = 500;

/** Counts as the server reports them. */
export type ImportReport = {
  totalRows: number;
  created: number;
  updated: number;
  /** Rows not imported (each has a reason in the error report). */
  failed: number;
  /** Imported rows flagged as possible duplicates for review. */
  duplicates: number;
  /** Rows matching a contact that was left alone (match rule "skip"). */
  skipped?: number | undefined;
};

export type ImportRun =
  | { status: 'idle' }
  /** `processedRows` only when the server reports it; never estimated here. */
  | {
      status: 'running';
      state: JobState;
      processedRows?: number | null | undefined;
      totalRows?: number | undefined;
      /** A stop was asked for: it takes effect after the rows being worked on. */
      stopping?: boolean | undefined;
    }
  | { status: 'completed'; report: ImportReport }
  /** `report`: what was imported before it stopped (those contacts stay). */
  | { status: 'stopped'; message: string; report: ImportReport | null }
  | { status: 'failed'; message: string; report?: ImportReport | null | undefined };

export type MappingProblem =
  | { kind: 'noIdentity'; message: string }
  | { kind: 'duplicateField'; columns: readonly number[]; message: string };

/** The mapping the wizard starts from: the server's suggestion, unknown field IDs dropped. */
export function initialMapping(
  preview: ImportPreview,
  fields: readonly ImportField[],
): Record<number, string | null> {
  const known = new Set(fields.map((field) => field.id));
  return Object.fromEntries(
    preview.columns.map((column) => {
      const suggested = preview.suggestedMapping[column.index] ?? null;
      return [column.index, suggested !== null && known.has(suggested) ? suggested : null];
    }),
  );
}

/**
 * What stops the mapping from being used: no phone or email column, or one field chosen for two
 * columns. The server checks again (rule 10).
 */
export function mappingProblems(
  mapping: ImportMapping,
  fields: readonly ImportField[],
): MappingProblem[] {
  const problems: MappingProblem[] = [];
  const byField = new Map<string, number[]>();
  for (const [index, fieldId] of Object.entries(mapping)) {
    if (fieldId === null) continue;
    byField.set(fieldId, [...(byField.get(fieldId) ?? []), Number(index)]);
  }
  for (const [fieldId, columns] of byField) {
    if (columns.length < 2) continue;
    const label = fields.find((field) => field.id === fieldId)?.label ?? fieldId;
    problems.push({
      kind: 'duplicateField',
      columns,
      message: `${label} is chosen for more than one column. Pick it once.`,
    });
  }
  const identifying = fields.filter((field) => field.identifies);
  if (identifying.length > 0 && !identifying.some((field) => byField.has(field.id))) {
    const names = identifying.map((field) => field.label.toLowerCase()).join(' or ');
    problems.push({
      kind: 'noIdentity',
      message: `Choose a ${names} column, so each row can become a contact.`,
    });
  }
  return problems;
}

/** Channels that still need a consent basis. */
export function missingConsent(
  channels: readonly ConsentChannel[],
  choice: ConsentChoice,
): ConsentChannel[] {
  return channels.filter((channel) => choice[channel] === undefined);
}

/** Channels whose chosen basis needs a note that is missing or too short. */
export function missingConsentNotes(
  channels: readonly ConsentChannel[],
  choice: ConsentChoice,
  notes: ConsentNotes,
  options: readonly ConsentBasisOption[],
): ConsentChannel[] {
  return channels.filter((channel) => {
    const option = options.find((item) => item.id === choice[channel]);
    return option?.needsNote === true && (notes[channel] ?? '').trim().length < CONSENT_NOTE_MIN;
  });
}
