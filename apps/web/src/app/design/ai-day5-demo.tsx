'use client';

import { useState } from 'react';
import {
  AiDraftBadge,
  AiPausedBanner,
  AiWorkingState,
  WriteWithAiButton,
  type AiPausedStatus,
  type AiWorkingPhase,
} from '@/components/ai';
import { Button } from '@/components/ui/button';

// SAMPLE DATA for design review only. No API calls, no real jobs, and no server state changes.

const PAUSED_OPTIONS: readonly AiPausedStatus[] = ['paused', 'loading', 'unavailable', 'active'];
const WORKING_OPTIONS: readonly AiWorkingPhase[] = ['working', 'completed', 'failed', 'idle'];

export function AiDay5Demo() {
  const [pausedStatus, setPausedStatus] = useState<AiPausedStatus>('paused');
  const [workingPhase, setWorkingPhase] = useState<AiWorkingPhase>('working');
  const [fieldText, setFieldText] = useState(
    'Sunrise Dental offers gentle family dentistry in Indiranagar.',
  );
  const [draft, setDraft] = useState<string | null>(
    'Gentle, modern dental care for families in Indiranagar — same-week appointments available.',
  );
  const [lastInstruction, setLastInstruction] = useState<string>('None');

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-caption font-semibold text-fg-muted">AI paused banner</p>
        <div className="flex flex-wrap gap-2">
          {PAUSED_OPTIONS.map((option) => (
            <Button
              key={option}
              size="sm"
              variant={pausedStatus === option ? 'primary' : 'secondary'}
              aria-pressed={pausedStatus === option}
              onClick={() => {
                setPausedStatus(option);
              }}
            >
              {option}
            </Button>
          ))}
        </div>
        <AiPausedBanner status={pausedStatus} />
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-caption font-semibold text-fg-muted">
          AI working state (no fake percentage unless provided)
        </p>
        <div className="flex flex-wrap gap-2">
          {WORKING_OPTIONS.map((option) => (
            <Button
              key={option}
              size="sm"
              variant={workingPhase === option ? 'primary' : 'secondary'}
              aria-pressed={workingPhase === option}
              onClick={() => {
                setWorkingPhase(option);
              }}
            >
              {option}
            </Button>
          ))}
        </div>
        <AiWorkingState
          phase={workingPhase}
          taskLabel="Drafting business description"
          statusLabel={
            workingPhase === 'working'
              ? 'Working on your draft…'
              : workingPhase === 'completed'
                ? 'Draft ready to review.'
                : undefined
          }
          errorMessage={
            workingPhase === 'failed' ? 'Sample error: could not reach the AI service.' : undefined
          }
          onRetry={() => {
            setWorkingPhase('working');
          }}
          onCancel={() => {
            setWorkingPhase('idle');
          }}
        />
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-caption font-semibold text-fg-muted">Write with AI + AI draft badge</p>
        <label htmlFor="day5-demo-field" className="text-caption text-fg-subtle">
          Sample field (preserved until Accept)
        </label>
        <textarea
          id="day5-demo-field"
          rows={3}
          value={fieldText}
          onChange={(event) => {
            setFieldText(event.target.value);
          }}
          className="w-full rounded-md border border-stroke-strong bg-surface p-3 text-body text-fg focus-visible:outline-2 focus-visible:outline-brand"
        />
        <WriteWithAiButton
          instructions={['Make shorter', 'Translate into Tamil']}
          onRequestDraft={(instruction) => {
            setLastInstruction(instruction ?? '(no instruction)');
            setDraft(
              instruction
                ? `Sample AI draft (${instruction}): Gentle family dental care in Indiranagar.`
                : 'Sample AI draft: Gentle family dental care in Indiranagar.',
            );
          }}
        />
        <p className="text-caption text-fg-subtle">Last requested instruction: {lastInstruction}</p>
        {draft && (
          <AiDraftBadge
            draftText={draft}
            onAccept={() => {
              setFieldText(draft);
              setDraft(null);
            }}
            onReject={() => {
              setDraft(null);
            }}
          />
        )}
      </div>
    </div>
  );
}
