'use client';

import { useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { CheckIcon, InfoIcon } from '@/components/ui/icons';
import {
  formatAnswer,
  missingRequired,
  type OnboardingAnswer,
  type OnboardingQuestion,
} from './onboarding-model';

export type OnboardingSummaryCardProps = {
  questions: readonly OnboardingQuestion[];
  answers: Readonly<Record<string, OnboardingAnswer>>;
  /** `drafts.write`. Hiding the buttons is not the security check (rule 11). */
  canEdit: boolean;
  /** POST …/onboarding/back for that question. */
  onEdit: (questionId: string) => Promise<void>;
  /** POST …/onboarding/finish. Throw to show a failure; it can be retried. */
  onFinish: () => Promise<void>;
};

/**
 * The summary card at the end of the chat (V1 plan 3.8): every answer, skipped ones marked, Edit on
 * each, and Finish. Finish stays disabled until the required questions are answered (the server
 * checks again), runs once, and locks after success so a double click cannot finish twice.
 */
export function OnboardingSummaryCard({
  questions,
  answers,
  canEdit,
  onEdit,
  onFinish,
}: OnboardingSummaryCardProps) {
  const action = usePendingAction();
  const [finished, setFinished] = useState(false);
  const missing = missingRequired(questions, answers);
  const locked = action.pending || finished;

  return (
    <Card className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title="Your Business Brain"
        description="Check your answers. Everything stays editable in the Business Brain later."
      />

      <dl className="divide-y divide-stroke">
        {questions.map((question) => {
          const answer = answers[question.id];
          const answered = answer?.status === 'answered';
          const isMissing = question.required && !answered;
          return (
            <div
              key={question.id}
              className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:gap-4"
            >
              <dt className="flex shrink-0 items-center gap-2 text-body font-semibold text-fg sm:w-48">
                {question.label}
                {isMissing && <Badge tone="warning">Required</Badge>}
              </dt>
              <dd className="flex min-w-0 flex-1 items-start justify-between gap-3">
                <span
                  className={
                    answered
                      ? 'text-body break-words whitespace-pre-line text-fg'
                      : 'text-body text-fg-muted italic'
                  }
                >
                  {answer?.status === 'answered'
                    ? formatAnswer(question, answer.value)
                    : answer?.status === 'skipped'
                      ? 'Skipped: it will be in your next steps'
                      : 'Not answered yet'}
                </span>
                {canEdit && (
                  <Button
                    size="sm"
                    variant="subtle"
                    disabled={locked}
                    aria-label={`Edit ${question.label}`}
                    onClick={() => {
                      void action.run(() => onEdit(question.id));
                    }}
                  >
                    {answered ? 'Edit' : 'Answer'}
                  </Button>
                )}
              </dd>
            </div>
          );
        })}
      </dl>

      {action.error && (
        <p role="alert" className="text-caption text-danger-fg">
          {action.error}
        </p>
      )}

      {finished ? (
        <p role="status" className="flex items-center gap-2 text-body text-fg">
          <CheckIcon className="shrink-0 text-success" />
          Onboarding finished. Your Brain is saved.
        </p>
      ) : canEdit ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
          {missing.length > 0 && (
            <p className="flex items-start gap-2 text-caption text-fg-muted sm:me-auto">
              <InfoIcon className="mt-0.5 shrink-0" aria-hidden="true" />
              Answer {missing.map((question) => question.label).join(', ')} to finish.
            </p>
          )}
          <Button
            variant="primary"
            disabled={locked || missing.length > 0}
            aria-busy={action.pending || undefined}
            onClick={() => {
              void action.run(onFinish).then((done) => {
                if (done) setFinished(true);
              });
            }}
          >
            {action.pending ? 'Finishing…' : 'Confirm and finish'}
          </Button>
        </div>
      ) : (
        <p className="flex items-start gap-2 text-body text-fg-subtle">
          <InfoIcon className="mt-0.5 shrink-0" aria-hidden="true" />
          Ask an Owner, Admin or Editor to finish onboarding.
        </p>
      )}
    </Card>
  );
}
