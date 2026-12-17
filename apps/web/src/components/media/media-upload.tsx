'use client';

import { useId, useRef, useState, type ChangeEvent } from 'react';
import type { UploadProgress } from '@/components/brain/brochure-upload';
import { Button } from '@/components/ui/button';
import { CheckIcon, ErrorIcon } from '@/components/ui/icons';
import { describeError } from '@/lib/api/errors';
import { cx } from '@/lib/cx';
import { formatFileSize, formatPercent } from '@/lib/format';
import { checkMediaFile, type MediaFormat } from './media-model';

export type MediaUploadProps = {
  formats: readonly MediaFormat[];
  locale: string;
  /**
   * Uploads one file: asks the API for a signed R2 link (POST …/media/uploads), sends the file
   * straight to R2, then reports completion (POST …/media/{id}/complete). Throw to show a
   * failure; an AbortError after Cancel is not a failure.
   */
  onUpload: (file: File, progress: UploadProgress) => Promise<void>;
  disabled?: boolean | undefined;
};

type EntryStatus = 'waiting' | 'uploading' | 'done' | 'failed' | 'cancelled' | 'refused';

type Entry = {
  key: number;
  file: File;
  status: EntryStatus;
  fraction: number | null;
  message: string | null;
};

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/**
 * "Upload files" plus a queue. Files go one at a time (large videos should not compete); each
 * shows its real progress and can be cancelled, and a failed one can be tried again. Unsupported
 * or oversized files are refused before uploading.
 */
export function MediaUpload({ formats, locale, onUpload, disabled = false }: MediaUploadProps) {
  const inputId = useId();
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  // The queue lives in refs too, so starting the next file never reads stale state.
  const queue = useRef<Entry[]>([]);
  const active = useRef<{ key: number; controller: AbortController } | null>(null);
  const nextKey = useRef(1);

  const formatSize = (bytes: number) => formatFileSize(bytes, locale);

  function update(key: number, change: Partial<Entry>) {
    queue.current = queue.current.map((entry) =>
      entry.key === key ? { ...entry, ...change } : entry,
    );
    setEntries(queue.current);
  }

  function pump() {
    if (active.current) return;
    const next = queue.current.find((entry) => entry.status === 'waiting');
    if (!next) return;
    const controller = new AbortController();
    active.current = { key: next.key, controller };
    update(next.key, { status: 'uploading', fraction: null, message: null });
    const onProgress = (fraction: number) => {
      if (controller.signal.aborted || !Number.isFinite(fraction)) return;
      update(next.key, { fraction: Math.min(1, Math.max(0, fraction)) });
    };
    onUpload(next.file, { onProgress, signal: controller.signal })
      .then(() => {
        update(next.key, controller.signal.aborted ? { status: 'cancelled' } : { status: 'done' });
      })
      .catch((error: unknown) => {
        update(
          next.key,
          controller.signal.aborted || isAbort(error)
            ? { status: 'cancelled' }
            : { status: 'failed', message: describeError(error) },
        );
      })
      .finally(() => {
        active.current = null;
        pump();
      });
  }

  function add(files: readonly File[]) {
    const added: Entry[] = files.map((file) => {
      const check = checkMediaFile(file, formats, formatSize);
      return {
        key: nextKey.current++,
        file,
        status: check.ok ? 'waiting' : 'refused',
        fraction: null,
        message: check.ok ? null : check.message,
      };
    });
    queue.current = [...queue.current, ...added];
    setEntries(queue.current);
    pump();
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) add(files);
  }

  function cancel(key: number) {
    if (active.current?.key === key) active.current.controller.abort();
    else update(key, { status: 'cancelled' });
  }

  function retry(key: number) {
    update(key, { status: 'waiting', message: null, fraction: null });
    pump();
  }

  function clearFinished() {
    queue.current = queue.current.filter(
      (entry) => entry.status === 'waiting' || entry.status === 'uploading',
    );
    setEntries(queue.current);
  }

  const accept = formats.map((format) => `${format.extension},${format.mimeType}`).join(',');
  const finished = entries.some(
    (entry) => entry.status !== 'waiting' && entry.status !== 'uploading',
  );
  const limits = Array.from(new Set(formats.map((format) => format.kind))).map((kind) => {
    const ofKind = formats.filter((format) => format.kind === kind);
    const max = Math.max(...ofKind.map((format) => format.maxBytes));
    return `${[...new Set(ofKind.map((format) => format.label))].join(', ')} up to ${formatSize(max)}`;
  });

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          id={inputId}
          type="file"
          multiple
          accept={accept}
          disabled={disabled}
          onChange={handleChange}
          className="peer sr-only"
          aria-label="Upload files"
        />
        <label
          htmlFor={inputId}
          aria-hidden="true"
          className={cx(
            'inline-flex h-8 items-center rounded-md bg-brand px-4 text-body font-semibold text-white',
            'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand',
            disabled
              ? 'cursor-not-allowed bg-surface-pressed text-fg-disabled'
              : 'cursor-pointer hover:bg-brand-hover',
          )}
        >
          Upload files
        </label>
        <p className="text-caption text-fg-subtle">{limits.join('; ')}.</p>
      </div>

      {entries.length > 0 && (
        <section aria-label="Uploads" className="flex flex-col gap-2">
          <ul className="flex flex-col gap-2">
            {entries.map((entry) => (
              <QueueRow
                key={entry.key}
                entry={entry}
                locale={locale}
                onCancel={() => {
                  cancel(entry.key);
                }}
                onRetry={() => {
                  retry(entry.key);
                }}
              />
            ))}
          </ul>
          {finished && (
            <Button size="sm" variant="subtle" className="self-start" onClick={clearFinished}>
              Clear finished
            </Button>
          )}
        </section>
      )}
    </div>
  );
}

function QueueRow({
  entry,
  locale,
  onCancel,
  onRetry,
}: {
  entry: Entry;
  locale: string;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const { file, status, fraction, message } = entry;
  const statusText: Record<EntryStatus, string> = {
    waiting: 'Waiting',
    uploading:
      fraction === null ? 'Uploading…' : `Uploading ${formatPercent(fraction * 100, locale)}`,
    done: 'Uploaded. Preparing the preview…',
    failed: 'Upload failed',
    cancelled: 'Cancelled',
    refused: 'Not uploaded',
  };
  return (
    <li className="flex flex-col gap-1.5 rounded-md bg-surface-subtle px-3 py-2">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {status === 'done' && <CheckIcon className="shrink-0 text-success" />}
          {(status === 'failed' || status === 'refused') && (
            <ErrorIcon className="shrink-0 text-danger" />
          )}
          <span className="truncate text-body text-fg">{file.name}</span>
          <span className="shrink-0 text-caption text-fg-muted">
            {formatFileSize(file.size, locale)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span
            role={status === 'failed' || status === 'refused' ? 'alert' : 'status'}
            className="text-caption text-fg-muted"
          >
            {statusText[status]}
          </span>
          {(status === 'waiting' || status === 'uploading') && (
            <Button
              size="sm"
              variant="subtle"
              aria-label={`Cancel ${file.name}`}
              onClick={onCancel}
            >
              Cancel
            </Button>
          )}
          {status === 'failed' && (
            <Button size="sm" aria-label={`Try ${file.name} again`} onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      </div>
      {status === 'uploading' && fraction !== null && (
        <div
          role="progressbar"
          aria-label={`Upload progress for ${file.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
          className="h-1.5 overflow-hidden rounded-full bg-stroke"
        >
          <div
            className="h-full rounded-full bg-brand"
            style={{ width: `${String(fraction * 100)}%` }}
          />
        </div>
      )}
      {message && <p className="text-caption text-danger-fg">{message}</p>}
    </li>
  );
}
