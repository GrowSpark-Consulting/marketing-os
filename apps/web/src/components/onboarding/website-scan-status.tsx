'use client';

import type { JobState } from '@marketing-os/contracts';
import { AiWorkingState } from '@/components/ai/ai-working-state';

export type WebsiteScanStatusProps = {
  /** The address being read, as the user sees it ("smiledental.in"). */
  site: string;
  /**
   * The scan's state as the server reports it: the website scan reports queued, running,
   * completed or failed (WEBSITE_SCAN_STATES, shared/onboarding.ts); `retrying` is kept for the
   * shared job states (shared/ai.ts).
   */
  state: JobState;
  /**
   * Shown only when the server says the scan can be run again. Omitted: no Try again button, and
   * the chat simply carries on with the questions.
   */
  onRetry?: (() => void) | undefined;
  className?: string | undefined;
};

/** "www.example.in/" → "example.in", for the status text. */
export function displaySite(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * "Reading your website…" inside the chat (V1 plan 3.8). The chat keeps asking questions while it
 * runs, and the confirm card appears below it when it is ready. Shows only the state the server
 * reports: no percentage, no time estimate, no cost notice (the scan never shows one in onboarding).
 */
export function WebsiteScanStatus({ site, state, onRetry, className }: WebsiteScanStatusProps) {
  const name = displaySite(site);

  if (state === 'failed') {
    return (
      <AiWorkingState
        phase="failed"
        taskLabel={`We could not read ${name}`}
        errorMessage="That is fine: we will carry on with the questions. You can add these details in your Business Brain later."
        onRetry={onRetry}
        className={className}
      />
    );
  }

  if (state === 'completed') {
    return (
      <AiWorkingState
        phase="completed"
        taskLabel={`Finished reading ${name}`}
        statusLabel="Check what we found below. Nothing is saved until you confirm."
        className={className}
      />
    );
  }

  const statusLabel =
    state === 'queued'
      ? 'Waiting to start. Keep answering; what we find will appear here.'
      : state === 'retrying'
        ? 'This is taking longer than usual, so we are trying again. Keep answering.'
        : 'Keep answering; what we find will appear here.';

  return (
    <AiWorkingState
      phase="working"
      taskLabel="Reading your website…"
      statusLabel={`${name}. ${statusLabel}`}
      className={className}
    />
  );
}
