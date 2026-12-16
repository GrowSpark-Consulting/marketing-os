'use client';

import { useId, useState, type SubmitEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ChevronDownIcon } from '@/components/ui/icons';
import { cx } from '@/lib/cx';

export type WriteWithAiButtonProps = {
  /** Called with an optional user instruction when the user requests an AI draft. */
  onRequestDraft: (instruction?: string) => void;
  /** True while the parent reports an AI draft request is running. */
  working?: boolean | undefined;
  /** Disables the control (for example when AI is paused or the field is read-only). */
  disabled?: boolean | undefined;
  label?: string;
  /** Optional quick instructions shown when the instruction panel is opened. */
  instructions?: readonly string[] | undefined;
  /** Allow opening the optional instruction input (default true). */
  allowCustomInstruction?: boolean;
  errorMessage?: string | null | undefined;
  className?: string | undefined;
};

/**
 * Trigger for AI-assisted writing on a text field. Calls `onRequestDraft` and never modifies the
 * field directly: the parent runs the API call and presents the returned text as a draft.
 */
export function WriteWithAiButton({
  onRequestDraft,
  working = false,
  disabled = false,
  label = 'Write with AI',
  instructions,
  allowCustomInstruction = true,
  errorMessage,
  className,
}: WriteWithAiButtonProps) {
  const inputId = useId();
  const panelId = useId();
  const [panelOpen, setPanelOpen] = useState(false);
  const [instruction, setInstruction] = useState('');

  const isDisabled = working || disabled;
  const hasInstructionOptions =
    allowCustomInstruction || (instructions !== undefined && instructions.length > 0);

  function submitInstruction(raw: string) {
    if (isDisabled) return;
    const trimmed = raw.trim();
    onRequestDraft(trimmed === '' ? undefined : trimmed);
  }

  function handleFormSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    submitInstruction(instruction);
  }

  return (
    <div className={cx('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          disabled={isDisabled}
          aria-busy={working ? true : undefined}
          onClick={() => {
            submitInstruction(panelOpen ? instruction : '');
          }}
        >
          {working && (
            <span
              aria-hidden="true"
              className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
            />
          )}
          {working ? 'Writing…' : label}
        </Button>

        {hasInstructionOptions && (
          <Button
            size="sm"
            variant="subtle"
            disabled={isDisabled}
            aria-expanded={panelOpen}
            aria-controls={panelId}
            aria-label="Add AI instruction"
            onClick={() => {
              setPanelOpen((open) => !open);
            }}
          >
            <ChevronDownIcon className={cx('transition-transform', panelOpen && 'rotate-180')} />
            <span>Instruction</span>
          </Button>
        )}
      </div>

      {hasInstructionOptions && panelOpen && (
        <form
          id={panelId}
          onSubmit={handleFormSubmit}
          className="flex flex-col gap-2 rounded-md border border-stroke bg-surface-subtle p-3"
        >
          {instructions && instructions.length > 0 && (
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label="Suggested instructions"
            >
              {instructions.map((preset) => (
                <Button
                  key={preset}
                  size="sm"
                  variant="secondary"
                  disabled={isDisabled}
                  onClick={() => {
                    setInstruction(preset);
                    submitInstruction(preset);
                  }}
                >
                  {preset}
                </Button>
              ))}
            </div>
          )}

          {allowCustomInstruction && (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={inputId} className="sr-only">
                AI writing instruction
              </label>
              <input
                id={inputId}
                type="text"
                value={instruction}
                disabled={isDisabled}
                placeholder="Optional instruction (e.g. Make shorter)"
                onChange={(event) => {
                  setInstruction(event.target.value);
                }}
                className="h-8 min-w-0 flex-1 rounded-md border border-stroke-strong bg-surface px-3 text-body text-fg placeholder:text-fg-subtle focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"
              />
              <Button size="sm" type="submit" variant="primary" disabled={isDisabled}>
                Generate draft
              </Button>
            </div>
          )}
        </form>
      )}

      {errorMessage && (
        <p role="alert" className="text-caption text-danger-fg">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
