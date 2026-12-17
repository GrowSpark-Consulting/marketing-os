'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { describeError } from '@/lib/api/errors';
import type { DataState } from '@/lib/api/hooks';
import { cx } from '@/lib/cx';
import { formatPercent } from '@/lib/format';
import { AiMessage } from './ai-message';
import type { AllowanceLevel } from './allowance';
import { Credits } from './credits';
import { finiteOrNull, knownLevel } from './usage';

/**
 * The server's estimate for one heavy task (POST …/ai/estimate, contracts shared/ai.ts). Display
 * props: `toHeavyTaskEstimate` in ./adapters maps the API response to this.
 */
export type HeavyTaskEstimate = {
  estimatedCredits: number | null;
  /** The share of the monthly allowance this task would use, in percent, from the server. */
  percentOfAllowance: number | null;
  /**
   * The server says the task cannot run now (a heavy task at the `reached` level). Continue is
   * disabled. The API still makes the decision: this only saves a request that would be refused.
   */
  blocked?: boolean | null | undefined;
};

/** The business's allowance as the server reports it; used for context only, never to block. */
export type HeavyTaskAllowance = {
  allowanceCredits: number | null;
  level?: AllowanceLevel | null | undefined;
};

export type HeavyTaskChoice = {
  /**
   * The user ticked "Don't remind me for this task". Intent only: this component does not save
   * it. The parent saves it on the server (PUT …/ai/reminders/{task}).
   */
  dontRemind: boolean;
};

export type HeavyTaskNoticeProps = {
  open: boolean;
  /** The task, in the user's words ("Build my website with AI"). */
  taskLabel: string;
  /** Optional sentence about what the task does. */
  taskDescription?: string | undefined;
  /** The estimate, loaded by the parent (the component makes no API calls). */
  estimate: DataState<HeavyTaskEstimate>;
  /** Shown as "Try again" when the estimate failed to load. */
  onRetryEstimate?: (() => void) | undefined;
  allowance?: HeavyTaskAllowance | null | undefined;
  locale: string;
  /**
   * The user chose Continue. Called at most once per opening. The parent starts the task (through
   * the API, which still checks the allowance and the confirmation) and closes the notice.
   */
  onContinue: (choice: HeavyTaskChoice) => void;
  /** Cancel, the close button, Escape or a click outside. Nothing runs. */
  onCancel: () => void;
  continueLabel?: string;
  /**
   * Show "Don't remind me for this task". False for roles the API does not let save the choice
   * (Viewers: the reminders endpoint needs drafts.write). Default true.
   */
  allowDontRemind?: boolean | undefined;
};

/** A usable estimate: a finite, non-negative number of credits from the server. */
export function validEstimatedCredits(
  estimate: HeavyTaskEstimate | null | undefined,
): number | null {
  const credits = finiteOrNull(estimate?.estimatedCredits);
  return credits !== null && credits >= 0 ? credits : null;
}

type Share = { kind: 'percent'; percent: number } | { kind: 'no-allowance' } | { kind: 'unknown' };

/**
 * What to say about the share of the allowance. The percentage is the server's, never worked out;
 * a known allowance of 0 is said in words (the server reports it as 100%).
 */
function shareOf(
  estimate: HeavyTaskEstimate,
  allowance: HeavyTaskAllowance | null | undefined,
): Share {
  if (finiteOrNull(allowance?.allowanceCredits) === 0) return { kind: 'no-allowance' };
  const percent = finiteOrNull(estimate.percentOfAllowance);
  return percent !== null && percent >= 0 ? { kind: 'percent', percent } : { kind: 'unknown' };
}

/**
 * The notice shown before a heavy AI task runs (V1 plan 9.8): estimated credits and the share of
 * the monthly allowance, with Continue or Cancel and "Don't remind me for this task".
 *
 * It only informs and reports the user's choice: opening it starts nothing, it deducts nothing,
 * and it never decides whether a task may run (the API does). Continue is disabled only while
 * there is no usable estimate to show.
 */
export function HeavyTaskNotice({
  open,
  taskLabel,
  taskDescription,
  estimate,
  onRetryEstimate,
  allowance,
  locale,
  onContinue,
  onCancel,
  continueLabel = 'Continue',
  allowDontRemind = true,
}: HeavyTaskNoticeProps) {
  const checkboxId = useId();
  const [dontRemind, setDontRemind] = useState(false);
  const [chosen, setChosen] = useState(false);
  // Each opening starts fresh: the box unticked and Continue usable again.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDontRemind(false);
      setChosen(false);
    }
  }

  const credits = estimate.status === 'success' ? validEstimatedCredits(estimate.data) : null;
  const blocked = estimate.status === 'success' && estimate.data.blocked === true;
  const canContinue = credits !== null && !blocked && !chosen;

  function handleContinue() {
    if (!canContinue) return;
    setChosen(true);
    onContinue({ dontRemind });
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      title="This task uses more AI credits"
      description={taskLabel}
      footer={
        <>
          <Button onClick={onCancel} data-autofocus>
            Cancel
          </Button>
          <Button variant="primary" disabled={!canContinue} onClick={handleContinue}>
            {continueLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {taskDescription && <p className="text-body text-fg-subtle">{taskDescription}</p>}

        {estimate.status === 'loading' && (
          <SkeletonGroup label="Estimating AI credits…">
            <div className="grid grid-cols-1 gap-4 rounded-lg bg-surface-subtle p-4 sm:grid-cols-2">
              <div>
                <Skeleton className="h-3 w-24" />
                <Skeleton className="mt-2 h-7 w-32" />
              </div>
              <div>
                <Skeleton className="h-3 w-36" />
                <Skeleton className="mt-2 h-7 w-20" />
              </div>
            </div>
          </SkeletonGroup>
        )}

        {estimate.status === 'error' && (
          <AiMessage tone="danger" role="alert" title="The estimate could not be loaded">
            {describeError(estimate.error)} The task cannot continue without an estimate.
            {onRetryEstimate && (
              <div className="mt-2">
                <Button size="sm" onClick={onRetryEstimate}>
                  Try again
                </Button>
              </div>
            )}
          </AiMessage>
        )}

        {estimate.status === 'success' &&
          (credits === null ? (
            <AiMessage tone="danger" role="alert" title="No estimate available">
              We could not get a credit estimate for this task, so it cannot continue. Try again
              later.
            </AiMessage>
          ) : (
            <EstimateFigures
              credits={credits}
              share={shareOf(estimate.data, allowance)}
              locale={locale}
            />
          ))}

        {blocked ? (
          <AiMessage tone="danger" title="Your monthly AI allowance is used up">
            Heavy AI tasks like this one are paused until the allowance resets next month.
          </AiMessage>
        ) : (
          knownLevel(allowance?.level) === 'reached' && (
            <AiMessage tone="warning" title="Your monthly AI allowance is used up">
              Heavy AI tasks may be blocked until the allowance resets, so this task may not run.
            </AiMessage>
          )
        )}

        {allowDontRemind && (
          <div className="flex items-start gap-2">
            <input
              id={checkboxId}
              type="checkbox"
              checked={dontRemind}
              // Nothing to continue without an estimate, so nothing to remember either.
              disabled={!canContinue}
              onChange={(event) => {
                setDontRemind(event.target.checked);
              }}
              className="mt-0.5 size-4 shrink-0 accent-brand disabled:opacity-50"
            />
            <label
              htmlFor={checkboxId}
              className={cx('text-body', canContinue ? 'text-fg' : 'text-fg-disabled')}
            >
              Don’t remind me for this task
            </label>
          </div>
        )}
      </div>
    </Modal>
  );
}

function EstimateFigures({
  credits,
  share,
  locale,
}: {
  credits: number;
  share: Share;
  locale: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-1 gap-4 rounded-lg bg-surface-subtle p-4 sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-caption text-fg-subtle">Estimated credits</dt>
          <dd className="mt-0.5 text-body tabular-nums">
            <Credits value={credits} locale={locale} valueClassName="text-title-2" />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-caption text-fg-subtle">Share of monthly allowance</dt>
          <dd className="mt-0.5 text-body text-fg tabular-nums">
            {share.kind === 'percent' ? (
              <span className="text-title-2 font-semibold">
                {formatPercent(share.percent, locale)}
              </span>
            ) : share.kind === 'no-allowance' ? (
              <span className="text-fg-subtle">No monthly allowance set</span>
            ) : (
              <span className="text-fg-subtle">Not available</span>
            )}
          </dd>
        </div>
      </dl>
      {share.kind === 'percent' && share.percent > 100 && (
        <AiMessage tone="warning" title="More than your whole monthly allowance">
          This task is estimated to use more credits than the business’s monthly allowance.
        </AiMessage>
      )}
      <p className="text-caption text-fg-subtle">This is an estimate, not a final amount.</p>
    </div>
  );
}
