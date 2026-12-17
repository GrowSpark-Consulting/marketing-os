import type { Route } from 'next';
import Link from 'next/link';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { CheckIcon, InfoIcon, SuccessIcon } from '@/components/ui/icons';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { cx } from '@/lib/cx';

/**
 * One "next step" on the empty dashboard (GET …/dashboard/summary, Week 2 Backend Plan day 10:
 * skipped onboarding questions and setup tasks). UI type; the item shape is pending Dev A
 * (contract-requests/onboarding-and-dashboard.md).
 */
export type NextStep = {
  id: string;
  label: string;
  description?: string | undefined;
  done: boolean;
  /** Where to do it. Omitted: the screen is not built yet, so no link is shown. */
  href?: string | undefined;
  /** Link text ("Add your phone number"). Defaults to "Start". */
  actionLabel?: string | undefined;
};

export type NextStepsState =
  | { status: 'loading' }
  | { status: 'error'; message: string; onRetry: () => void }
  | { status: 'ready'; steps: readonly NextStep[] };

export type NextStepsChecklistProps = {
  state: NextStepsState;
  /** Members who can change the business see the links; Viewers see the list only. */
  canAct: boolean;
  className?: string | undefined;
};

/** The "next steps" checklist. The count comes from the steps the server sent, nothing else. */
export function NextStepsChecklist({ state, canAct, className }: NextStepsChecklistProps) {
  const progressId = useId();

  if (state.status === 'loading') {
    return (
      <Card className={className}>
        <CardHeader title="Next steps" />
        <SkeletonGroup label="Loading next steps…" className="flex flex-col gap-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </SkeletonGroup>
      </Card>
    );
  }

  if (state.status === 'error') {
    return (
      <Card className={className}>
        <CardHeader title="Next steps" />
        <div role="alert" className="flex flex-col items-start gap-3">
          <p className="text-body text-fg">{state.message}</p>
          <Button size="sm" onClick={state.onRetry}>
            Try again
          </Button>
        </div>
      </Card>
    );
  }

  const { steps } = state;
  const done = steps.filter((step) => step.done).length;

  if (steps.length === 0 || done === steps.length) {
    return (
      <Card className={className}>
        <CardHeader title="Next steps" />
        <EmptyState
          icon={<SuccessIcon />}
          title="You are all set"
          description="Setup is complete. New suggestions will appear here."
        />
      </Card>
    );
  }

  return (
    <Card className={cx('flex flex-col gap-3', className)}>
      <CardHeader
        className="mb-0"
        title="Next steps"
        description="Finish setting up so Marketing OS can start working for you."
      />
      <div className="flex flex-col gap-1.5">
        <p id={progressId} className="text-caption text-fg-muted">
          {String(done)} of {String(steps.length)} done
        </p>
        <div
          role="progressbar"
          aria-labelledby={progressId}
          aria-valuemin={0}
          aria-valuemax={steps.length}
          aria-valuenow={done}
          className="h-1.5 overflow-hidden rounded-full bg-stroke"
        >
          <div
            className="h-full rounded-full bg-success"
            style={{ width: `${String((done / steps.length) * 100)}%` }}
          />
        </div>
      </div>

      <ul aria-label="Next steps" className="flex flex-col">
        {steps.map((step) => (
          <li key={step.id} className="flex items-start gap-3 py-3">
            <span
              aria-hidden="true"
              className={cx(
                'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border',
                step.done
                  ? 'border-success bg-success text-white [&_svg]:size-3.5'
                  : 'border-stroke-strong bg-surface',
              )}
            >
              {step.done && <CheckIcon />}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p
                  className={cx(
                    'text-body',
                    step.done ? 'text-fg-muted line-through' : 'font-semibold text-fg',
                  )}
                >
                  {step.label}
                  <span className="sr-only">{step.done ? ' (done)' : ' (to do)'}</span>
                </p>
                {step.description && !step.done && (
                  <p className="mt-0.5 text-caption text-fg-subtle">{step.description}</p>
                )}
              </div>
              {!step.done && canAct && step.href && (
                <Link
                  // Server-provided (pending contract), so typed routes cannot check it.
                  href={step.href as Route}
                  className="inline-flex h-7 shrink-0 items-center self-start rounded-md border border-stroke-strong bg-surface px-3 text-caption font-semibold text-fg hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                  {step.actionLabel ?? 'Start'}
                  <span className="sr-only">: {step.label}</span>
                </Link>
              )}
            </div>
          </li>
        ))}
      </ul>

      {!canAct && (
        <p className="flex items-start gap-2 text-caption text-fg-muted">
          <InfoIcon className="mt-0.5 shrink-0" aria-hidden="true" />
          Ask an Owner or Admin to complete these steps.
        </p>
      )}
    </Card>
  );
}
