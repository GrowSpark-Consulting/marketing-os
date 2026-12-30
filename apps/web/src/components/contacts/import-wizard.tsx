'use client';

import { IMPORT_CONSENT_QUESTION, importConsentStatement } from '@marketing-os/contracts';
import { useId, useState } from 'react';
import {
  BrochureUpload,
  type BrochureFormat,
  type UploadProgress,
} from '@/components/brain/brochure-upload';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { AiWorkingState } from '@/components/ai/ai-working-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { CheckIcon, InfoIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cx } from '@/lib/cx';
import { CONSENT_CHANNEL_LABELS, type ConsentChannel } from './contact-model';
import {
  CONSENT_NOTE_MAX,
  initialMapping,
  mappingProblems,
  missingConsent,
  missingConsentNotes,
  type ConsentBasisOption,
  type ConsentChoice,
  type ConsentNotes,
  type ImportField,
  type ImportMapping,
  type ImportPreview,
  type ImportReport,
  type ImportRun,
  type MatchRuleOption,
} from './import-model';

export type ImportPreviewState =
  | { status: 'none' }
  /** The server is reading the uploaded file to build the preview. */
  | { status: 'reading'; fileName: string }
  | { status: 'failed'; message: string }
  | { status: 'ready'; preview: ImportPreview };

export type ImportWizardProps = {
  /** Accepted files and the size limit, from the contract (CSV and Excel, 20 MB in the plan). */
  formats: readonly BrochureFormat[];
  maxBytes: number;
  locale: string;
  /** Signs the upload, sends the file straight to R2 and starts the import (POST …/imports). */
  onUpload: (file: File, progress: UploadProgress) => Promise<void>;
  preview: ImportPreviewState;
  fields: readonly ImportField[];
  consentChannels: readonly ConsentChannel[];
  consentBases: readonly ConsentBasisOption[];
  /** Named in the statement that is kept as proof of consent. */
  businessName: string;
  /** What a row matching an existing contact does, chosen before the import starts. */
  matchRules: readonly MatchRuleOption[];
  matchRule: string;
  onMatchRuleChange: (id: string) => void;
  run: ImportRun;
  /**
   * Confirms the mapping, the consent basis and, for bases that need it, how and when they agreed;
   * the import job starts. Throw to show a failure.
   */
  onStart: (mapping: ImportMapping, consent: ConsentChoice, notes: ConsentNotes) => Promise<void>;
  /**
   * Opens the error report through a short-lived signed link; given only while there is one. It lists
   * rows not imported, and notes on rows imported in part.
   */
  onDownloadErrors?: (() => Promise<void>) | undefined;
  /** Clears the import so another file can be chosen. */
  onStartOver: () => void;
  /**
   * Stops a running import after its current batch (`POST …/imports/{id}/cancel`). Contacts
   * already imported stay. Shown to members who can import.
   */
  onCancelImport?: (() => Promise<void>) | undefined;
  /** Hiding the wizard is not the security check (rule 11). */
  canImport: boolean;
};

type Step = 'upload' | 'columns' | 'consent' | 'import';

const STEPS: readonly { id: Step; label: string }[] = [
  { id: 'upload', label: 'Upload' },
  { id: 'columns', label: 'Columns' },
  { id: 'consent', label: 'Consent' },
  { id: 'import', label: 'Import' },
];

/**
 * The contact import wizard: upload → columns → consent → import and report. The server reads the
 * file and does the import; this component never parses the file itself. Counts, progress and the
 * report are shown only as the server reports them.
 */
export function ImportWizard(props: ImportWizardProps) {
  const { preview, run, canImport } = props;

  if (!canImport) {
    return (
      <Card>
        <CardHeader title="Import contacts" />
        <p className="flex items-start gap-2 text-body text-fg-subtle">
          <InfoIcon className="mt-0.5 shrink-0" aria-hidden="true" />
          Ask an Owner, Admin or Editor to import contacts.
        </p>
      </Card>
    );
  }

  return (
    <Card className="flex flex-col gap-5">
      <CardHeader
        className="mb-0"
        title="Import contacts"
        description="Bring in contacts from a CSV or Excel file. Nothing is imported until you confirm."
      />
      {run.status !== 'idle' ? (
        <>
          <Steps current="import" />
          <ImportProgress {...props} />
        </>
      ) : preview.status === 'ready' ? (
        // Keyed by file, so a new file starts the mapping afresh.
        <ReviewSteps key={preview.preview.fileName} {...props} preview={preview.preview} />
      ) : (
        <>
          <Steps current="upload" />
          <UploadStep {...props} />
        </>
      )}
    </Card>
  );
}

function Steps({ current }: { current: Step }) {
  const index = STEPS.findIndex((step) => step.id === current);
  return (
    <ol aria-label="Import steps" className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {STEPS.map((step, position) => {
        const done = position < index;
        const active = position === index;
        return (
          <li
            key={step.id}
            aria-current={active ? 'step' : undefined}
            className={cx(
              'flex items-center gap-2 text-caption',
              active ? 'font-semibold text-fg' : done ? 'text-fg-muted' : 'text-fg-subtle',
            )}
          >
            <span
              aria-hidden="true"
              className={cx(
                'grid size-5 place-items-center rounded-full border text-[11px] [&_svg]:size-3',
                done
                  ? 'border-success bg-success text-white'
                  : active
                    ? 'border-brand bg-brand text-white'
                    : 'border-stroke-strong',
              )}
            >
              {done ? <CheckIcon /> : position + 1}
            </span>
            {step.label}
            {done && <span className="sr-only"> (done)</span>}
          </li>
        );
      })}
    </ol>
  );
}

function UploadStep({ formats, maxBytes, locale, onUpload, preview }: ImportWizardProps) {
  return (
    <div className="flex flex-col gap-3">
      {preview.status === 'reading' ? (
        <AiWorkingState
          phase="working"
          taskLabel={`Reading ${preview.fileName}…`}
          statusLabel="Finding the columns and the first rows. This can take a moment for a large file."
        />
      ) : (
        <BrochureUpload
          title="Upload a contacts file"
          pickerLabel="Choose a contacts file"
          formats={formats}
          maxBytes={maxBytes}
          locale={locale}
          onUpload={onUpload}
        />
      )}
      {preview.status === 'failed' && (
        <p role="alert" className="text-body text-danger-fg">
          {preview.message} Choose the file again, or another file.
        </p>
      )}
      <p className="text-caption text-fg-muted">
        The file needs a row with the column names. Each contact needs a phone number or an email.
      </p>
    </div>
  );
}

type ReviewStepsProps = Omit<ImportWizardProps, 'preview'> & { preview: ImportPreview };

/** Columns → consent → confirm, all before anything is imported. */
function ReviewSteps(props: ReviewStepsProps) {
  const { preview, fields, consentChannels, consentBases, locale, onStart, onStartOver } = props;
  const { matchRules, matchRule, onMatchRuleChange, businessName } = props;
  const [step, setStep] = useState<'columns' | 'consent' | 'confirm'>('columns');
  const [mapping, setMapping] = useState<Record<number, string | null>>(() =>
    initialMapping(preview, fields),
  );
  const [consent, setConsent] = useState<Partial<Record<ConsentChannel, string>>>({});
  const [notes, setNotes] = useState<Partial<Record<ConsentChannel, string>>>({});
  const [showProblems, setShowProblems] = useState(false);
  const start = usePendingAction();
  const ruleName = useId();
  const number = new Intl.NumberFormat(locale);

  const problems = mappingProblems(mapping, fields);
  const missing = missingConsent(consentChannels, consent);
  const missingNotes = missingConsentNotes(consentChannels, consent, notes, consentBases);
  const duplicateColumns = new Set(
    problems.flatMap((problem) => (problem.kind === 'duplicateField' ? problem.columns : [])),
  );

  return (
    <>
      <Steps current={step === 'columns' ? 'columns' : step === 'consent' ? 'consent' : 'import'} />

      {step === 'columns' && (
        <section aria-labelledby="import-columns" className="flex flex-col gap-3">
          <div>
            <h3 id="import-columns" className="text-body font-semibold text-fg">
              Match the columns
            </h3>
            <p className="text-caption text-fg-subtle">
              {preview.fileName}: {number.format(preview.totalRows)}{' '}
              {preview.totalRows === 1 ? 'row' : 'rows'}. Samples come from the first{' '}
              {number.format(preview.rows.length)}. We suggested a match for each column; check
              them.
            </p>
            {preview.readAs && <p className="text-caption text-fg-subtle">{preview.readAs}</p>}
          </div>
          <Table caption="Columns in your file" hideCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Column in your file</TableHead>
                <TableHead>Sample values</TableHead>
                <TableHead className="w-56">Import as</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.columns.map((column) => {
                const samples = preview.rows
                  .map((row) => row[column.index] ?? '')
                  .filter((cell) => cell.trim() !== '')
                  .slice(0, 3);
                // About the suggestion, so it goes once another field is chosen.
                const chosen = mapping[column.index] ?? null;
                const note =
                  chosen !== null && chosen === preview.suggestedMapping[column.index]
                    ? preview.suggestionNotes?.[column.index]
                    : undefined;
                return (
                  <TableRow key={column.index}>
                    <TableCell className="font-semibold">{column.header || '(no name)'}</TableCell>
                    <TableCell className="max-w-64 text-fg-subtle">
                      <span className="block truncate">{samples.join(', ') || '(empty)'}</span>
                    </TableCell>
                    <TableCell>
                      <Select
                        label={<span className="sr-only">Import {column.header} as</span>}
                        value={mapping[column.index] ?? ''}
                        error={
                          showProblems && duplicateColumns.has(column.index)
                            ? 'Chosen twice'
                            : undefined
                        }
                        onChange={(event) => {
                          const value = event.target.value;
                          setMapping((current) => ({
                            ...current,
                            [column.index]: value === '' ? null : value,
                          }));
                        }}
                      >
                        <option value="">Do not import</option>
                        {fields.map((field) => (
                          <option key={field.id} value={field.id}>
                            {field.label}
                          </option>
                        ))}
                      </Select>
                      {note && (note.unsure || note.reason) && (
                        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-fg-subtle">
                          {note.unsure && <Badge tone="warning">Please check</Badge>}
                          {note.reason}
                        </p>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {showProblems && problems.length > 0 && (
            <ul role="alert" className="flex flex-col gap-1 text-body text-danger-fg">
              {problems.map((problem) => (
                <li key={problem.message}>{problem.message}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap justify-between gap-2">
            <Button variant="subtle" onClick={onStartOver}>
              Choose another file
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const ready = problems.length === 0;
                // Problems show only after Continue on this step; the next step starts clean.
                setShowProblems(!ready);
                if (ready) setStep('consent');
              }}
            >
              Continue
            </Button>
          </div>
        </section>
      )}

      {step === 'consent' && (
        <section aria-labelledby="import-consent" className="flex flex-col gap-4">
          <div>
            <h3 id="import-consent" className="text-body font-semibold text-fg">
              {IMPORT_CONSENT_QUESTION}
            </h3>
            <p className="text-caption text-fg-subtle">
              Answer for each channel. Contacts imported without consent are saved, but cannot be
              messaged on that channel.
            </p>
          </div>
          {consentChannels.map((channel) => (
            <ConsentBasisGroup
              key={channel}
              channel={channel}
              options={consentBases}
              statement={importConsentStatement(channel, businessName)}
              value={consent[channel]}
              invalid={showProblems && consent[channel] === undefined}
              onChange={(value) => {
                setConsent((current) => ({ ...current, [channel]: value }));
              }}
              note={notes[channel] ?? ''}
              noteInvalid={showProblems && missingNotes.includes(channel)}
              onNoteChange={(value) => {
                setNotes((current) => ({ ...current, [channel]: value }));
              }}
            />
          ))}
          {showProblems && missing.length > 0 && (
            <p role="alert" className="text-body text-danger-fg">
              Choose an answer for{' '}
              {missing.map((channel) => CONSENT_CHANNEL_LABELS[channel]).join(' and ')}.
            </p>
          )}
          {showProblems && missing.length === 0 && missingNotes.length > 0 && (
            <p role="alert" className="text-body text-danger-fg">
              Say how and when they agreed for{' '}
              {missingNotes.map((channel) => CONSENT_CHANNEL_LABELS[channel]).join(' and ')}.
            </p>
          )}
          <div className="flex flex-wrap justify-between gap-2">
            <Button
              variant="subtle"
              onClick={() => {
                setStep('columns');
              }}
            >
              Back
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const ready = missing.length === 0 && missingNotes.length === 0;
                setShowProblems(!ready);
                if (ready) setStep('confirm');
              }}
            >
              Continue
            </Button>
          </div>
        </section>
      )}

      {step === 'confirm' && (
        <section aria-labelledby="import-confirm" className="flex flex-col gap-4">
          <h3 id="import-confirm" className="text-body font-semibold text-fg">
            Ready to import
          </h3>
          <dl className="grid gap-x-6 gap-y-2 text-body sm:grid-cols-[auto_1fr]">
            <dt className="text-fg-muted">File</dt>
            <dd className="text-fg">
              {preview.fileName}, {number.format(preview.totalRows)}{' '}
              {preview.totalRows === 1 ? 'row' : 'rows'}
            </dd>
            <dt className="text-fg-muted">Columns imported</dt>
            <dd className="text-fg">
              {preview.columns
                .filter((column) => (mapping[column.index] ?? null) !== null)
                .map((column) => {
                  const field = fields.find((item) => item.id === mapping[column.index]);
                  return `${column.header} → ${field?.label ?? ''}`;
                })
                .join(', ')}
            </dd>
            {consentChannels.map((channel) => (
              <ConsentSummary
                key={channel}
                channel={channel}
                option={consentBases.find((option) => option.id === consent[channel])}
                note={notes[channel]}
              />
            ))}
          </dl>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-body font-semibold text-fg">
              When you already have a contact with the same phone or email
            </legend>
            {matchRules.map((rule) => (
              <label key={rule.id} className="flex cursor-pointer items-start gap-2.5 text-body">
                <input
                  type="radio"
                  name={ruleName}
                  value={rule.id}
                  checked={matchRule === rule.id}
                  disabled={start.pending}
                  onChange={() => {
                    onMatchRuleChange(rule.id);
                  }}
                  className="mt-1 size-4 shrink-0 accent-brand"
                />
                <span className="min-w-0">
                  <span className="text-fg">{rule.label}</span>
                  <span className="block text-caption text-fg-subtle">{rule.description}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="text-caption text-fg-muted">
            Phone numbers and emails are tidied up. Imported contacts are not treated as new leads:
            no welcome message or new-lead alert is sent.
          </p>
          {start.error && (
            <p role="alert" className="text-body text-danger-fg">
              {start.error}
            </p>
          )}
          <div className="flex flex-wrap justify-between gap-2">
            <Button
              variant="subtle"
              disabled={start.pending}
              onClick={() => {
                setStep('consent');
              }}
            >
              Back
            </Button>
            <Button
              variant="primary"
              disabled={start.pending}
              aria-busy={start.pending || undefined}
              onClick={() => {
                void start.run(() => onStart(mapping, consent, notes));
              }}
            >
              {start.pending ? 'Starting…' : `Import ${number.format(preview.totalRows)} rows`}
            </Button>
          </div>
        </section>
      )}
    </>
  );
}

function ConsentBasisGroup({
  channel,
  options,
  statement,
  value,
  invalid,
  onChange,
  note,
  noteInvalid,
  onNoteChange,
}: {
  channel: ConsentChannel;
  options: readonly ConsentBasisOption[];
  /** What the person confirms with "Yes". The API saves it as proof, so it is shown to them. */
  statement: string;
  value: string | undefined;
  invalid: boolean;
  onChange: (value: string) => void;
  note: string;
  noteInvalid: boolean;
  onNoteChange: (value: string) => void;
}) {
  const name = useId();
  const noteId = useId();
  const statementId = useId();
  return (
    <fieldset
      aria-invalid={invalid || undefined}
      className={cx(
        'flex flex-col gap-2 rounded-md border p-3',
        invalid ? 'border-danger' : 'border-stroke',
      )}
    >
      <legend className="px-1 text-body font-semibold text-fg">
        {CONSENT_CHANNEL_LABELS[channel]}
      </legend>
      {options.map((option) => {
        const confirms = value === option.id && option.needsNote === true;
        return (
          <div key={option.id} className="flex flex-col gap-1">
            <label className="flex cursor-pointer items-start gap-2.5 text-body">
              <input
                type="radio"
                name={name}
                value={option.id}
                checked={value === option.id}
                aria-describedby={confirms ? statementId : undefined}
                onChange={() => {
                  onChange(option.id);
                }}
                className="mt-1 size-4 shrink-0 accent-brand"
              />
              <span className="min-w-0">
                <span className="text-fg">{option.label}</span>
                {option.description && (
                  <span className="block text-caption text-fg-subtle">{option.description}</span>
                )}
              </span>
            </label>
            {confirms && (
              <>
                <p id={statementId} className="pl-6 text-caption text-fg-subtle">
                  {statement}
                </p>
                <div className="flex flex-col gap-1 pl-6">
                  <label htmlFor={noteId} className="text-caption font-semibold text-fg">
                    How and when did they agree?
                  </label>
                  <textarea
                    id={noteId}
                    rows={2}
                    maxLength={CONSENT_NOTE_MAX}
                    value={note}
                    aria-invalid={noteInvalid || undefined}
                    placeholder="For example: signed our paper form at the clinic, Jan–Mar 2026"
                    onChange={(event) => {
                      onNoteChange(event.target.value);
                    }}
                    className={cx(
                      'rounded-md border bg-surface px-3 py-2 text-body text-fg',
                      noteInvalid ? 'border-danger' : 'border-stroke-strong',
                    )}
                  />
                  <span className="text-caption text-fg-subtle">We keep this as proof.</span>
                </div>
              </>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

function ConsentSummary({
  channel,
  option,
  note,
}: {
  channel: ConsentChannel;
  option: ConsentBasisOption | undefined;
  note: string | undefined;
}) {
  return (
    <>
      <dt className="text-fg-muted">{CONSENT_CHANNEL_LABELS[channel]}</dt>
      <dd className="flex flex-wrap items-center gap-2 text-fg">
        {option?.label}
        {option?.noConsent && <Badge tone="warning">Cannot be messaged</Badge>}
        {option?.needsNote && note && (
          <span className="block w-full text-caption text-fg-subtle">“{note.trim()}”</span>
        )}
      </dd>
    </>
  );
}

function ImportProgress({
  run,
  locale,
  onDownloadErrors,
  onStartOver,
  onCancelImport,
  canImport,
}: ImportWizardProps) {
  const download = usePendingAction();
  const cancel = usePendingAction();
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const number = new Intl.NumberFormat(locale);

  if (run.status === 'running') {
    const processed = run.processedRows;
    const done =
      typeof processed !== 'number'
        ? null
        : run.totalRows
          ? `${number.format(processed)} of ${number.format(run.totalRows)} rows done.`
          : `${number.format(processed)} rows done so far.`;
    return (
      <div className="flex flex-col items-start gap-3">
        <AiWorkingState
          phase="working"
          taskLabel={run.stopping ? 'Stopping the import…' : 'Importing contacts…'}
          statusLabel={
            run.stopping
              ? `${done ?? ''} It stops after the rows it is working on now.`.trim()
              : done !== null
                ? `${done} You can leave this page; the import keeps going.`
                : run.state === 'queued'
                  ? 'Waiting to start. You can leave this page; the import keeps going.'
                  : 'You can leave this page; the import keeps going.'
          }
        />
        {canImport && onCancelImport && !run.stopping && (
          <Button
            disabled={cancel.pending}
            onClick={() => {
              cancel.clearError();
              setConfirmingCancel(true);
            }}
          >
            Stop import
          </Button>
        )}
        <Modal
          open={confirmingCancel}
          onOpenChange={(open) => {
            if (!cancel.pending) setConfirmingCancel(open);
          }}
          title="Stop this import?"
          description="It stops after the rows it is working on now. Contacts already imported stay in your list."
          size="sm"
          footer={
            <>
              <Button
                disabled={cancel.pending}
                onClick={() => {
                  setConfirmingCancel(false);
                }}
              >
                Keep importing
              </Button>
              <Button
                variant="danger"
                disabled={cancel.pending}
                onClick={() => {
                  if (!onCancelImport) return;
                  void cancel.run(onCancelImport).then((ok) => {
                    if (ok) setConfirmingCancel(false);
                  });
                }}
              >
                {cancel.pending ? 'Stopping…' : 'Stop import'}
              </Button>
            </>
          }
        >
          {cancel.error && (
            <p role="alert" className="text-caption text-danger">
              {cancel.error}
            </p>
          )}
        </Modal>
      </div>
    );
  }

  if (run.status === 'idle') return null;
  const report = run.report ?? null;
  return (
    <div className="flex flex-col gap-4">
      {run.status === 'completed' && (
        <p role="status" className="flex items-center gap-2 text-body font-semibold text-fg">
          <CheckIcon className="shrink-0 text-success" />
          Import finished
        </p>
      )}
      {run.status === 'stopped' && (
        <p role="status" className="text-body text-fg">
          {run.message}
        </p>
      )}
      {run.status === 'failed' && (
        <p role="alert" className="text-body text-danger-fg">
          {run.message}
        </p>
      )}
      {report && <ReportCounts report={report} format={(value) => number.format(value)} />}
      {download.error && (
        <p role="alert" className="text-body text-danger-fg">
          {download.error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {onDownloadErrors && (
          <Button
            disabled={download.pending}
            aria-busy={download.pending || undefined}
            onClick={() => {
              void download.run(onDownloadErrors);
            }}
          >
            {download.pending ? 'Preparing…' : 'Download error report'}
          </Button>
        )}
        <Button variant="subtle" onClick={onStartOver}>
          {run.status === 'failed' ? 'Start over' : 'Import another file'}
        </Button>
      </div>
    </div>
  );
}

function ReportCounts({
  report,
  format,
}: {
  report: ImportReport;
  format: (value: number) => string;
}) {
  const rows: readonly (readonly [string, number, string?])[] = [
    ['Rows in the file', report.totalRows],
    ['New contacts', report.created],
    ['Existing contacts updated', report.updated],
    ...(report.skipped === undefined
      ? []
      : [['Existing contacts left as they are', report.skipped] as const]),
    ['Possible duplicates to review', report.duplicates],
    ['Rows not imported', report.failed, 'Each one is listed with its reason in the error report.'],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {rows.map(([label, value, hint]) => (
        <div key={label} className="rounded-md bg-surface-subtle px-3 py-2">
          <dt className="text-caption text-fg-muted">{label}</dt>
          <dd className="text-subtitle font-semibold text-fg tabular-nums">{format(value)}</dd>
          {hint && value > 0 && <dd className="text-caption text-fg-subtle">{hint}</dd>}
        </div>
      ))}
    </dl>
  );
}
