'use client';

import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { CheckIcon, ErrorIcon } from '@/components/ui/icons';
import { cx } from '@/lib/cx';
import { formatPercent } from '@/lib/format';
import { meterFill } from './allowance';

/**
 * Display-only phases for the AI working indicator. These are UI presentation states supplied by
 * the parent, not an API job-status enum (which is deferred until Dev A's job contract lands).
 */
export type AiWorkingPhase = 'idle' | 'working' | 'completed' | 'failed';

export type AiWorkingStateProps = {
  phase: AiWorkingPhase;
  /** User-facing description of the AI task ("Drafting website copy"). */
  taskLabel: string;
  /** Optional status or stage text supplied by the server/parent. */
  statusLabel?: string | undefined;
  /**
   * Optional progress percentage (0–100) supplied by the server. When omitted or null, no
   * percentage bar or number is shown (never fakes progress).
   */
  progressPercent?: number | null | undefined;
  /** Locale used only when `progressPercent` is supplied. */
  locale?: string;
  /** Shown when `phase === 'failed'`. */
  errorMessage?: string | undefined;
  onRetry?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
  className?: string | undefined;
};

/**
 * Displays the current AI working, completed, or failed state using only parent-supplied props.
 * Never polls, starts jobs, shows fake progress percentages, or exposes models, tokens, or costs.
 */
export function AiWorkingState({
  phase,
  taskLabel,
  statusLabel,
  progressPercent,
  locale = 'en-IN',
  errorMessage,
  onRetry,
  onCancel,
  className,
}: AiWorkingStateProps) {
  const labelId = useId();
  if (phase === 'idle') return null;

  const hasPercent = typeof progressPercent === 'number' && Number.isFinite(progressPercent);
  const clamped = hasPercent ? meterFill(progressPercent) : null;
  const percentText = hasPercent ? formatPercent(clamped ?? 0, locale) : null;

  const boxTone =
    phase === 'failed'
      ? 'border-danger/30 bg-danger-tint'
      : phase === 'completed'
        ? 'border-success/30 bg-success-tint'
        : 'border-stroke bg-surface-subtle';

  return (
    <div
      role={phase === 'failed' ? 'alert' : 'status'}
      aria-live={phase === 'failed' ? 'assertive' : 'polite'}
      aria-busy={phase === 'working' ? true : undefined}
      aria-labelledby={labelId}
      className={cx(
        'flex min-w-0 flex-col gap-2.5 rounded-md border px-4 py-3',
        boxTone,
        className,
      )}
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          {phase === 'working' && (
            <span
              aria-hidden="true"
              className="mt-1 size-4 shrink-0 animate-spin rounded-full border-2 border-brand border-t-transparent"
            />
          )}
          {phase === 'completed' && <CheckIcon className="mt-0.5 text-success" />}
          {phase === 'failed' && <ErrorIcon className="mt-0.5 text-danger" />}
          <div className="min-w-0">
            <p id={labelId} className="text-body font-semibold text-fg">
              {taskLabel}
            </p>
            {statusLabel && <p className="mt-0.5 text-caption text-fg-muted">{statusLabel}</p>}
            {phase === 'failed' && errorMessage && (
              <p className="mt-0.5 text-body text-fg">{errorMessage}</p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {percentText !== null && phase === 'working' && (
            <span className="text-caption font-semibold text-fg tabular-nums">{percentText}</span>
          )}
          {phase === 'working' && onCancel && (
            <Button size="sm" variant="subtle" onClick={onCancel}>
              Cancel
            </Button>
          )}
          {phase === 'failed' && onRetry && (
            <Button size="sm" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      </div>

      {phase === 'working' && clamped !== null && (
        <div
          role="progressbar"
          aria-labelledby={labelId}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={clamped}
          className="h-1.5 overflow-hidden rounded-full bg-stroke"
        >
          <div className="h-full rounded-full bg-brand" style={{ width: `${clamped}%` }} />
        </div>
      )}
    </div>
  );
}
