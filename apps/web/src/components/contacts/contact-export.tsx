'use client';

import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { AiWorkingState } from '@/components/ai/ai-working-state';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { formatDateTime } from '@/lib/format';

/** What to export (Week 2 Backend Plan day 12: "the filtered contacts or leads"). */
export type ExportKind = 'contacts' | 'leads';

export type ExportState =
  | { status: 'idle' }
  | { status: 'running' }
  /** A short-lived signed link from the server, and when it stops working (ISO 8601). */
  | { status: 'ready'; url: string; expiresAt: string; fileName: string }
  | { status: 'failed'; message: string };

/** An export made in the last days; its file is kept for 24 hours. */
export type ExportHistoryItem = {
  id: string;
  createdAt: string;
  status: 'running' | 'ready' | 'deleted' | 'failed';
  rowCount: number | null;
};

export type ContactExportProps = {
  /** Admin and above (Week 2 Backend Plan day 12). Hiding the button is not the check (rule 11). */
  canExport: boolean;
  /** "3 filters applied", or null when the list is not filtered. */
  filterSummary: string | null;
  state: ExportState;
  /** Starts the export job. Throw to show a failure. */
  onExport: (kind: ExportKind) => Promise<void>;
  /** Clears a finished or failed export (closing the dialog). */
  onReset: () => void;
  /** Asks for a new link to the same file once the shown one has expired. Throw to show a failure. */
  onNewLink?: (() => Promise<void>) | undefined;
  /** Earlier exports, read each time the dialog opens. */
  loadHistory?: (() => Promise<readonly ExportHistoryItem[]>) | undefined;
  /** Downloads an earlier export's file while it is kept. Throw to show a failure. */
  onDownloadEarlier?: ((id: string) => Promise<void>) | undefined;
  business: { locale: string; timezone: string };
};

/**
 * "Export CSV" for the contact list. The server writes the file and returns a signed link valid
 * for a short time; the dialog shows when it expires and offers a new link after that. Exports
 * are recorded in the activity log.
 */
export function ContactExport({
  canExport,
  filterSummary,
  state,
  onExport,
  onReset,
  onNewLink,
  loadHistory,
  onDownloadEarlier,
  business,
}: ContactExportProps) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ExportKind>('contacts');
  const start = usePendingAction();
  const renew = usePendingAction();
  const expired = useExpired(state.status === 'ready' ? state.expiresAt : null);

  if (!canExport) return null;

  const close = () => {
    setOpen(false);
    if (state.status === 'ready' || state.status === 'failed') onReset();
  };

  const scope = filterSummary ? `the list as filtered now (${filterSummary})` : 'all contacts';

  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        Export CSV
      </Button>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title="Export contacts"
        description={`The file includes ${scope}. Exports are recorded in the activity log.`}
        footer={
          state.status === 'idle' ? (
            <>
              <Button variant="subtle" onClick={close}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={start.pending}
                aria-busy={start.pending || undefined}
                onClick={() => {
                  void start.run(() => onExport(kind));
                }}
              >
                {start.pending ? 'Starting…' : 'Export'}
              </Button>
            </>
          ) : (
            <Button onClick={close}>Close</Button>
          )
        }
      >
        {state.status === 'idle' && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-body font-semibold text-fg">What to export</legend>
            {(
              [
                ['contacts', 'Contacts', 'Everyone in the list.'],
                ['leads', 'Leads only', 'Only open leads (new or contacted).'],
              ] as const
            ).map(([value, label, description]) => (
              <label key={value} className="flex cursor-pointer items-start gap-2.5 text-body">
                <input
                  type="radio"
                  name="export-kind"
                  value={value}
                  checked={kind === value}
                  onChange={() => {
                    setKind(value);
                  }}
                  className="mt-1 size-4 shrink-0 accent-brand"
                />
                <span>
                  <span className="text-fg">{label}</span>
                  <span className="block text-caption text-fg-subtle">{description}</span>
                </span>
              </label>
            ))}
            {start.error && (
              <p role="alert" className="text-body text-danger-fg">
                {start.error}
              </p>
            )}
          </fieldset>
        )}

        {state.status === 'running' && (
          <AiWorkingState
            phase="working"
            taskLabel="Preparing your file…"
            statusLabel="Large lists take a little longer."
          />
        )}

        {state.status === 'ready' &&
          (expired ? (
            <div className="flex flex-col items-start gap-2">
              <p role="alert" className="text-body text-fg">
                The download link has expired.{' '}
                {onNewLink ? 'The file is kept for 24 hours.' : 'Close this and export again.'}
              </p>
              {onNewLink && (
                <Button
                  disabled={renew.pending}
                  onClick={() => {
                    void renew.run(onNewLink);
                  }}
                >
                  {renew.pending ? 'Getting a new link…' : 'Get a new link'}
                </Button>
              )}
              {renew.error && (
                <p role="alert" className="text-body text-danger-fg">
                  {renew.error}
                </p>
              )}
            </div>
          ) : (
            <div role="status" className="flex flex-col items-start gap-2">
              <a
                href={state.url}
                download={state.fileName}
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center rounded-md bg-brand px-4 text-body font-semibold text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              >
                Download {state.fileName}
              </a>
              <p className="text-caption text-fg-muted">
                The link works until {formatDateTime(state.expiresAt, business)}.
              </p>
            </div>
          ))}

        {state.status === 'failed' && (
          <p role="alert" className="text-body text-danger-fg">
            {state.message}
          </p>
        )}

        {state.status === 'idle' && loadHistory && (
          <EarlierExports load={loadHistory} onDownload={onDownloadEarlier} business={business} />
        )}
      </Modal>
    </>
  );
}

const HISTORY_LABELS: Readonly<Record<ExportHistoryItem['status'], string>> = {
  running: 'Being prepared',
  ready: 'Ready',
  deleted: 'File deleted',
  failed: 'Failed',
};

/** Read when the dialog opens (the modal mounts its content then). */
function EarlierExports({
  load,
  onDownload,
  business,
}: {
  load: () => Promise<readonly ExportHistoryItem[]>;
  onDownload: ((id: string) => Promise<void>) | undefined;
  business: { locale: string; timezone: string };
}) {
  const [items, setItems] = useState<readonly ExportHistoryItem[] | 'error' | null>(null);
  const download = usePendingAction();
  // Once per opening: `load` is a new function on every render of the page.
  const [read] = useState(() => load);
  useEffect(() => {
    let active = true;
    read().then(
      (loaded) => {
        if (active) setItems(loaded);
      },
      () => {
        if (active) setItems('error');
      },
    );
    return () => {
      active = false;
    };
  }, [read]);

  if (items === null || (items !== 'error' && items.length === 0)) return null;
  return (
    <section aria-labelledby="earlier-exports" className="mt-5 flex flex-col gap-2">
      <h3 id="earlier-exports" className="text-body font-semibold text-fg">
        Earlier exports
      </h3>
      {items === 'error' ? (
        <p className="text-caption text-fg-muted">They could not be loaded.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((item) => {
            const made = formatDateTime(item.createdAt, business);
            return (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-body text-fg">
                  {made}
                  {item.rowCount !== null && (
                    <span className="text-caption text-fg-muted">
                      {' '}
                      · {new Intl.NumberFormat(business.locale).format(item.rowCount)}{' '}
                      {item.rowCount === 1 ? 'contact' : 'contacts'}
                    </span>
                  )}
                </span>
                {item.status === 'ready' && onDownload ? (
                  <Button
                    size="sm"
                    disabled={download.pending}
                    aria-label={`Download the export of ${made}`}
                    onClick={() => {
                      void download.run(() => onDownload(item.id));
                    }}
                  >
                    Download
                  </Button>
                ) : (
                  <Badge>{HISTORY_LABELS[item.status]}</Badge>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {download.error && (
        <p role="alert" className="text-body text-danger-fg">
          {download.error}
        </p>
      )}
    </section>
  );
}

/** True once `expiresAt` has passed; re-renders at that moment. */
function useExpired(expiresAt: string | null): boolean {
  const [now, setNow] = useState(() => Date.now());
  const at = expiresAt === null ? null : Date.parse(expiresAt);
  useEffect(() => {
    if (at === null || Number.isNaN(at)) return;
    // Also runs at once (delay 0) for a link that has already expired when it arrives.
    const wait = Math.max(0, at - Date.now() + 50);
    // setTimeout's limit is about 24.8 days; a signed link lives minutes.
    const timer = setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.min(wait, 2_147_000_000),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [at]);
  return at !== null && !Number.isNaN(at) && now >= at;
}
