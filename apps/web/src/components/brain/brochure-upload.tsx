'use client';

import { useId, useRef, useState, type ChangeEvent } from 'react';
import { Button } from '@/components/ui/button';
import { CheckIcon, ErrorIcon } from '@/components/ui/icons';
import { describeError } from '@/lib/api/errors';
import { cx } from '@/lib/cx';
import { formatFileSize, formatPercent } from '@/lib/format';

/** One accepted file format. The list comes from Dev A's upload contract, never hard-coded here. */
export type BrochureFormat = { label: string; extension: string; mimeType: string };

/** Given to `onUpload`: report progress (0–1) as bytes go out, and stop when `signal` aborts. */
export type UploadProgress = { onProgress: (fraction: number) => void; signal: AbortSignal };

export type BrochureUploadProps = {
  formats: readonly BrochureFormat[];
  /** Size limit in bytes, from the contract. */
  maxBytes: number;
  locale: string;
  /**
   * Uploads the file and resolves when the upload is complete. The parent owns the transfer: it
   * asks the API for a signed R2 URL, sends the file straight to R2 (never through our API) and
   * reports completion. Throw to show a failure; an AbortError after Cancel is not a failure.
   */
  onUpload: (file: File, progress: UploadProgress) => Promise<void>;
  disabled?: boolean | undefined;
  /** Heading of the drop area. Defaults to "Upload a brochure" (reused for contact imports). */
  title?: string | undefined;
  /** Accessible name of the file picker. Defaults to "Choose a brochure". */
  pickerLabel?: string | undefined;
  className?: string | undefined;
};

type State =
  | { status: 'idle'; notice?: 'cancelled' }
  | { status: 'invalid'; message: string }
  | { status: 'uploading'; file: File; fraction: number | null }
  | { status: 'failed'; file: File; message: string }
  | { status: 'uploaded'; file: File };

function listFormats(formats: readonly BrochureFormat[]): string {
  const labels = [...new Set(formats.map((format) => format.label))];
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} or ${labels.at(-1) ?? ''}`;
}

/** Quick client check for feedback before uploading. The API checks the real file type again. */
function matchesFormat(file: File, formats: readonly BrochureFormat[]): boolean {
  const name = file.name.toLowerCase();
  return formats.some(
    (format) =>
      name.endsWith(format.extension.toLowerCase()) &&
      (file.type === '' || file.type === format.mimeType),
  );
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * Brochure upload (Week 2, day 9): choose a file, see its name, size and upload progress, cancel,
 * and retry after a failure. It never saves anything to the Brain: extraction results go to the
 * confirm card, and only its Confirm saves.
 */
export function BrochureUpload({
  formats,
  maxBytes,
  locale,
  onUpload,
  disabled = false,
  title = 'Upload a brochure',
  pickerLabel = 'Choose a brochure',
  className,
}: BrochureUploadProps) {
  const inputId = useId();
  const [state, setState] = useState<State>({ status: 'idle' });
  const controller = useRef<AbortController | null>(null);

  const uploading = state.status === 'uploading';
  const formatText = listFormats(formats);

  function start(file: File) {
    // A ref, so a second file in the same tick cannot start a second upload.
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setState({ status: 'uploading', file, fraction: null });
    const onProgress = (fraction: number) => {
      if (abort.signal.aborted || !Number.isFinite(fraction)) return;
      const clamped = Math.min(1, Math.max(0, fraction));
      setState((current) =>
        current.status === 'uploading' && current.file === file
          ? { ...current, fraction: clamped }
          : current,
      );
    };
    onUpload(file, { onProgress, signal: abort.signal })
      .then(() => {
        setState(
          abort.signal.aborted
            ? { status: 'idle', notice: 'cancelled' }
            : { status: 'uploaded', file },
        );
      })
      .catch((error: unknown) => {
        setState(
          abort.signal.aborted || isAbort(error)
            ? { status: 'idle', notice: 'cancelled' }
            : { status: 'failed', file, message: describeError(error) },
        );
      })
      .finally(() => {
        controller.current = null;
      });
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Reset so choosing the same file again fires change again.
    event.target.value = '';
    if (!file) return;
    if (!matchesFormat(file, formats)) {
      setState({
        status: 'invalid',
        message: `${file.name} is not a supported file. Choose a ${formatText} file.`,
      });
      return;
    }
    if (file.size > maxBytes) {
      setState({
        status: 'invalid',
        message: `${file.name} is ${formatFileSize(file.size, locale)}. The limit is ${formatFileSize(maxBytes, locale)}.`,
      });
      return;
    }
    start(file);
  }

  const accept = formats.flatMap((format) => [format.extension, format.mimeType]).join(',');
  const pickerDisabled = disabled || uploading;

  return (
    <div className={cx('flex min-w-0 flex-col gap-3', className)}>
      <div className="flex flex-col gap-2 rounded-md border border-dashed border-stroke-strong p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-body font-semibold text-fg">{title}</p>
          <p className="text-caption text-fg-subtle">
            {formatText}, up to {formatFileSize(maxBytes, locale)}.
          </p>
        </div>
        <div>
          <input
            id={inputId}
            type="file"
            accept={accept}
            disabled={pickerDisabled}
            onChange={handleChange}
            className="peer sr-only"
            aria-label={pickerLabel}
          />
          <label
            htmlFor={inputId}
            aria-hidden="true"
            className={cx(
              'inline-flex h-8 items-center rounded-md border border-stroke-strong bg-surface px-4 text-body font-semibold text-fg',
              'peer-focus-visible:outline-2 peer-focus-visible:outline-brand',
              pickerDisabled
                ? 'cursor-not-allowed text-fg-disabled'
                : 'cursor-pointer hover:bg-surface-hover',
            )}
          >
            Choose file
          </label>
        </div>
      </div>

      {state.status === 'invalid' && (
        <p role="alert" className="text-caption text-danger-fg">
          {state.message}
        </p>
      )}

      {state.status === 'idle' && state.notice === 'cancelled' && (
        <p role="status" className="text-caption text-fg-subtle">
          Upload cancelled.
        </p>
      )}

      {state.status === 'uploading' && (
        <div
          role="status"
          aria-label={`Uploading ${state.file.name}`}
          aria-busy="true"
          className="flex flex-col gap-2 rounded-md border border-stroke bg-surface-subtle px-4 py-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-body font-semibold break-all text-fg">{state.file.name}</p>
              <p className="text-caption text-fg-muted">
                {formatFileSize(state.file.size, locale)}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {state.fraction !== null && (
                <span className="text-caption font-semibold text-fg tabular-nums">
                  {formatPercent(state.fraction * 100, locale)}
                </span>
              )}
              <Button
                size="sm"
                variant="subtle"
                aria-label="Cancel upload"
                onClick={() => {
                  controller.current?.abort();
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
          {state.fraction === null ? (
            <p className="text-caption text-fg-muted">Starting upload…</p>
          ) : (
            <div
              role="progressbar"
              aria-label={`Upload progress for ${state.file.name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor(state.fraction * 100)}
              className="h-1.5 overflow-hidden rounded-full bg-stroke"
            >
              <div
                className="h-full rounded-full bg-brand"
                style={{ width: `${String(state.fraction * 100)}%` }}
              />
            </div>
          )}
        </div>
      )}

      {state.status === 'failed' && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-md border border-danger/30 bg-danger-tint px-4 py-3"
        >
          <div className="flex min-w-0 items-start gap-2">
            <ErrorIcon className="mt-0.5 shrink-0 text-danger" />
            <div className="min-w-0">
              <p className="text-body font-semibold break-all text-fg">
                Could not upload {state.file.name}
              </p>
              <p className="text-body text-fg">{state.message}</p>
            </div>
          </div>
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => {
              start(state.file);
            }}
          >
            Try again
          </Button>
        </div>
      )}

      {state.status === 'uploaded' && (
        <p role="status" className="flex items-center gap-2 text-body text-fg">
          <CheckIcon className="shrink-0 text-success" />
          <span className="break-all">{state.file.name} uploaded.</span>
        </p>
      )}
    </div>
  );
}
