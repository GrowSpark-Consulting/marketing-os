'use client';

import { type ReactNode, type SubmitEvent, useEffect, useId, useRef, useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { InfoIcon, SparkleIcon } from '@/components/ui/icons';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import { cx } from '@/lib/cx';
import {
  formatAnswer,
  normaliseUrl,
  validateAnswer,
  type OnboardingAnswer,
  type OnboardingAnswerSource,
  type OnboardingAnswerValue,
  type OnboardingProgress,
  type OnboardingQuestion,
} from './onboarding-model';
import { useKeepInPlace } from './use-keep-in-place';

/**
 * Suggestions for the current describing question (GET …/onboarding/suggestions/{questionId}).
 * They come from the AI or, when AI is unavailable, from the industry starter pack, so there is no
 * error state: `none` simply shows the text box on its own.
 */
export type OnboardingSuggestions =
  { status: 'loading' } | { status: 'ready'; items: readonly string[] } | { status: 'none' };

export type OnboardingChatProps = {
  /** The question list, in the order the server asks it. */
  questions: readonly OnboardingQuestion[];
  /** Answers and skips so far, by question ID. */
  answers: Readonly<Record<string, OnboardingAnswer>>;
  /** The question the server is asking now; null once all are answered or skipped. */
  currentQuestionId: string | null;
  progress: OnboardingProgress;
  /** Suggestion cards for the current question (describing questions only). */
  suggestions?: OnboardingSuggestions | undefined;
  /** The AI's one follow-up when the answer to the current question was too vague, shown after it. */
  followUp?: string | null | undefined;
  /**
   * Shown in the chat right after a question's answer, by question ID: the website scan progress
   * and, when it is ready, the confirm card. The chat keeps asking while it runs.
   */
  after?: Readonly<Record<string, ReactNode>> | undefined;
  /**
   * A short note right above the input, for something that happened higher up in the chat while
   * the user kept answering ("We finished reading your website", with a link to the confirm card).
   */
  notice?: ReactNode;
  /** Shown at the end of the chat once there is no current question: the summary card. */
  summary?: ReactNode;
  /** `drafts.write`. Hiding the composer is not the security check (rule 11). */
  canEdit: boolean;
  /** POST …/onboarding/answers. Throw to show a failure; the typed answer is kept for a retry. */
  onAnswer: (
    questionId: string,
    value: OnboardingAnswerValue,
    source: OnboardingAnswerSource,
  ) => Promise<void>;
  /** POST …/onboarding/skip. Only offered on questions that are not required. */
  onSkip: (questionId: string) => Promise<void>;
  /** POST …/onboarding/back: ask an earlier question again to change its answer. */
  onEdit: (questionId: string) => Promise<void>;
  className?: string | undefined;
};

/**
 * The chat onboarding (V1 plan 3.8): one question at a time as chat bubbles, earlier answers stay
 * visible with an Edit button, Skip on optional questions, a progress bar from the server's count.
 * The server decides the next question (including the Instagram question when there is no website),
 * so the component never advances on its own: it only reports the user's choice through a callback.
 * One request at a time: Send, Skip and Edit share one pending action.
 */
export function OnboardingChat({
  questions,
  answers,
  currentQuestionId,
  progress,
  suggestions,
  followUp,
  after,
  notice,
  summary,
  canEdit,
  onAnswer,
  onSkip,
  onEdit,
  className,
}: OnboardingChatProps) {
  const action = usePendingAction();
  const current = questions.find((question) => question.id === currentQuestionId) ?? null;
  const history = questions.filter(
    (question) => question.id !== currentQuestionId && answers[question.id] !== undefined,
  );

  // Move focus to the composer once the server moves to another question, but not on the first
  // render (the page should not jump to the chat when it opens). Derived during render.
  const [firstQuestionId] = useState(currentQuestionId);
  const [focusComposer, setFocusComposer] = useState(false);
  if (!focusComposer && currentQuestionId !== firstQuestionId) setFocusComposer(true);

  // Content that appears or grows above the input (the confirm card, new bubbles) must not push
  // the question being answered down the page.
  const logRef = useRef<HTMLOListElement>(null);
  const inputAreaRef = useRef<HTMLDivElement>(null);
  useKeepInPlace(inputAreaRef, logRef);

  return (
    // overflow-anchor: none: useKeepInPlace does the anchoring, so the browser must not as well.
    <div className={cx('flex min-w-0 flex-col gap-4 [overflow-anchor:none]', className)}>
      <ProgressBar progress={progress} />

      <ol ref={logRef} role="log" aria-label="Onboarding chat" className="flex flex-col gap-3">
        {history.map((question) => {
          const answer = answers[question.id];
          if (!answer) return null;
          return (
            <li key={question.id} className="flex flex-col gap-3">
              <AssistantBubble>{question.prompt}</AssistantBubble>
              <OwnerBubble
                label={question.label}
                skipped={answer.status === 'skipped'}
                text={answer.status === 'answered' ? formatAnswer(question, answer.value) : null}
                onEdit={
                  canEdit
                    ? () => {
                        void action.run(() => onEdit(question.id));
                      }
                    : undefined
                }
                disabled={action.pending}
              />
              {after?.[question.id] !== undefined && (
                <div className="flex flex-col gap-3">{after[question.id]}</div>
              )}
            </li>
          );
        })}

        {current && (
          <li className="flex flex-col gap-3">
            <AssistantBubble>{current.prompt}</AssistantBubble>
            {followUp && <AssistantBubble>{followUp}</AssistantBubble>}
          </li>
        )}

        {notice !== undefined && notice !== null && notice !== false && <li>{notice}</li>}
      </ol>

      <div ref={inputAreaRef} className="flex flex-col gap-4">
        {current ? (
          canEdit ? (
            <Composer
              key={current.id}
              question={current}
              previous={answers[current.id]}
              suggestions={current.kind === 'describing' ? suggestions : undefined}
              autoFocus={focusComposer}
              pending={action.pending}
              error={action.error}
              onAnswer={(value, source) => action.run(() => onAnswer(current.id, value, source))}
              onSkip={() => action.run(() => onSkip(current.id))}
            />
          ) : (
            <p className="flex items-start gap-2 text-body text-fg-subtle">
              <InfoIcon className="mt-0.5 shrink-0" aria-hidden="true" />
              You can read the answers so far. Ask an Owner, Admin or Editor to answer the next
              question.
            </p>
          )
        ) : (
          summary
        )}

        {/* Errors from Edit (the composer shows its own Send and Skip errors). */}
        {!current && action.error && (
          <p role="alert" className="text-caption text-danger-fg">
            {action.error}
          </p>
        )}
      </div>
    </div>
  );
}

function ProgressBar({ progress }: { progress: OnboardingProgress }) {
  const labelId = useId();
  if (progress.total <= 0) return null;
  const done = Math.min(Math.max(progress.done, 0), progress.total);
  return (
    <div className="flex flex-col gap-1.5">
      <p id={labelId} className="text-caption text-fg-muted">
        {String(done)} of {String(progress.total)} questions done
      </p>
      <div
        role="progressbar"
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={done}
        className="h-1.5 overflow-hidden rounded-full bg-stroke"
      >
        <div
          className="h-full rounded-full bg-brand transition-[width] duration-300 motion-reduce:transition-none"
          style={{ width: `${String((done / progress.total) * 100)}%` }}
        />
      </div>
    </div>
  );
}

function AssistantBubble({ children }: { children: ReactNode }) {
  return (
    <div className="flex max-w-[88%] items-start gap-2 sm:max-w-[75%]">
      <span
        aria-hidden="true"
        className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-brand-tint text-brand [&_svg]:size-4"
      >
        <SparkleIcon />
      </span>
      <p className="rounded-lg rounded-tl-sm bg-surface-subtle px-3.5 py-2.5 text-body text-fg">
        <span className="sr-only">Marketing OS: </span>
        {children}
      </p>
    </div>
  );
}

function OwnerBubble({
  label,
  text,
  skipped,
  onEdit,
  disabled,
}: {
  label: string;
  text: string | null;
  skipped: boolean;
  onEdit: (() => void) | undefined;
  disabled: boolean;
}) {
  return (
    <div className="flex max-w-[88%] flex-col items-end gap-1 self-end sm:max-w-[75%]">
      <p
        className={cx(
          'rounded-lg rounded-tr-sm px-3.5 py-2.5 text-body break-words whitespace-pre-line',
          skipped ? 'bg-canvas text-fg-muted italic' : 'bg-brand-tint text-fg',
        )}
      >
        <span className="sr-only">You: </span>
        {skipped ? 'Skipped' : text}
      </p>
      {onEdit && (
        <Button
          size="sm"
          variant="subtle"
          disabled={disabled}
          aria-label={`Edit ${label}`}
          onClick={onEdit}
        >
          Edit
        </Button>
      )}
    </div>
  );
}

type ComposerProps = {
  question: OnboardingQuestion;
  previous: OnboardingAnswer | undefined;
  suggestions: OnboardingSuggestions | undefined;
  autoFocus: boolean;
  pending: boolean;
  error: string | null;
  onAnswer: (value: OnboardingAnswerValue, source: OnboardingAnswerSource) => Promise<boolean>;
  onSkip: () => Promise<boolean>;
};

/** The input for the current question. Keyed by question, so each question starts fresh. */
function Composer({
  question,
  previous,
  suggestions,
  autoFocus,
  pending,
  error,
  onAnswer,
  onSkip,
}: ComposerProps) {
  const previousValue = previous?.status === 'answered' ? previous.value : undefined;
  const [text, setText] = useState(typeof previousValue === 'string' ? previousValue : '');
  const [picked, setPicked] = useState<readonly string[]>(
    previousValue === undefined
      ? []
      : typeof previousValue === 'string'
        ? [previousValue]
        : previousValue,
  );
  // The suggestion the text came from, to tell "suggestion" from "suggestion edited".
  const [fromSuggestion, setFromSuggestion] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Once per question, after the save that led here has settled (a disabled input cannot be focused).
  const focused = useRef(false);
  useEffect(() => {
    if (!autoFocus || pending || focused.current) return;
    focused.current = true;
    formRef.current
      ?.querySelector<HTMLElement>('input:not([type=hidden]), textarea, button[aria-pressed]')
      ?.focus();
  }, [autoFocus, pending]);

  const isChoice = question.kind === 'choice';

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const value: OnboardingAnswerValue = isChoice
      ? question.multiple
        ? picked
        : (picked[0] ?? '')
      : text.trim();
    const problem = validateAnswer(question, isChoice ? picked : value);
    setInvalid(problem);
    if (problem) return;

    let source: OnboardingAnswerSource = 'typed';
    if (isChoice) source = 'chip';
    else if (fromSuggestion !== null) {
      source = fromSuggestion.trim() === value ? 'suggestion' : 'suggestionEdited';
    }
    const sent =
      question.kind === 'url' && typeof value === 'string' ? (normaliseUrl(value) ?? value) : value;
    void onAnswer(sent, source);
  }

  function toggle(value: string, selected: boolean) {
    setInvalid(null);
    setPicked((current) => {
      if (!question.multiple) return selected ? [value] : [];
      return selected ? [...current, value] : current.filter((item) => item !== value);
    });
  }

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={submit}
      aria-label={`Answer: ${question.label}`}
      className="flex flex-col gap-3 rounded-lg border border-stroke-strong bg-surface p-3 sm:p-4"
    >
      {isChoice ? (
        <fieldset className="flex flex-col gap-2" disabled={pending}>
          <legend className="mb-2 text-body font-semibold text-fg">
            {question.label}
            {question.multiple && (
              <span className="ms-1 font-normal text-fg-subtle">(pick one or more)</span>
            )}
          </legend>
          <ChipGroup label={question.label}>
            {(question.options ?? []).map((option) => (
              <Chip
                key={option.value}
                label={option.label}
                selected={picked.includes(option.value)}
                disabled={pending}
                onSelectedChange={(selected) => {
                  toggle(option.value, selected);
                }}
              />
            ))}
          </ChipGroup>
          {invalid && (
            <p role="alert" className="text-caption text-danger-fg">
              {invalid}
            </p>
          )}
        </fieldset>
      ) : (
        <>
          {question.kind === 'describing' && (
            <SuggestionCards
              suggestions={suggestions}
              disabled={pending}
              onPick={(suggestion) => {
                setText(suggestion);
                setFromSuggestion(suggestion);
                setInvalid(null);
              }}
            />
          )}
          {question.kind === 'describing' ? (
            <TextAreaField
              label={question.label}
              rows={3}
              value={text}
              placeholder={question.placeholder ?? 'Type your answer, or pick a suggestion above'}
              maxLength={question.maxLength}
              disabled={pending}
              error={invalid ?? undefined}
              onChange={(event) => {
                setText(event.target.value);
                setInvalid(null);
              }}
            />
          ) : (
            <TextField
              label={question.label}
              type={question.kind === 'url' ? 'url' : 'text'}
              inputMode={question.kind === 'url' ? 'url' : undefined}
              autoComplete="off"
              value={text}
              placeholder={question.placeholder}
              maxLength={question.maxLength}
              disabled={pending}
              error={invalid ?? undefined}
              onChange={(event) => {
                setText(event.target.value);
                setInvalid(null);
              }}
            />
          )}
        </>
      )}

      {error && !invalid && (
        <p role="alert" className="text-caption text-danger-fg">
          {error} Your answer is still here.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {question.required ? (
          <Badge className="me-auto">Required</Badge>
        ) : (
          <Button
            variant="subtle"
            className="me-auto"
            disabled={pending}
            onClick={() => {
              setInvalid(null);
              void onSkip();
            }}
          >
            {question.skipLabel ?? 'Skip'}
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={pending} aria-busy={pending || undefined}>
          {pending ? 'Saving…' : 'Send'}
        </Button>
      </div>
    </form>
  );
}

function SuggestionCards({
  suggestions,
  disabled,
  onPick,
}: {
  suggestions: OnboardingSuggestions | undefined;
  disabled: boolean;
  onPick: (suggestion: string) => void;
}) {
  const titleId = useId();
  if (!suggestions || suggestions.status === 'none') return null;
  if (suggestions.status === 'loading') {
    return (
      <SkeletonGroup label="Writing suggestions…" className="grid gap-2 sm:grid-cols-2">
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </SkeletonGroup>
    );
  }
  if (suggestions.items.length === 0) return null;
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h3 id={titleId} className="text-caption text-fg-muted">
        Suggestions: tap one to use it, then edit it if you like
      </h3>
      <ul className="grid gap-2 sm:grid-cols-2">
        {suggestions.items.map((suggestion) => (
          <li key={suggestion}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onPick(suggestion);
              }}
              className="h-full w-full rounded-md border border-stroke-strong bg-surface px-3 py-2 text-start text-body text-fg hover:border-brand hover:bg-brand-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:text-fg-disabled"
            >
              <span className="sr-only">Use suggestion: </span>
              {suggestion}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
