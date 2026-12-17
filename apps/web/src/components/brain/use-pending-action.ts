'use client';

import { useCallback, useRef, useState } from 'react';
import { describeError } from '@/lib/api/errors';
import type { DraftDecisionLock } from './draft-decision-lock';

/** What a Brain editor callback may return: nothing, or a promise the editor waits for. */
export type MaybePromise = void | Promise<void>;

/**
 * Runs one async action at a time. A second call while the first is running is ignored (a ref,
 * so it holds even before React re-renders the disabled button): double clicks are safe. A thrown
 * error becomes a sentence for an inline message. `run` resolves true when the action succeeded.
 *
 * With a `lock`, the action is also refused (not queued) while any other action sharing that lock
 * runs; it takes the lock while it runs and releases it after success or failure.
 */
export function usePendingAction(lock?: DraftDecisionLock) {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (action: () => MaybePromise): Promise<boolean> => {
      if (inFlight.current) return false;
      if (lock && !lock.tryAcquire()) return false;
      inFlight.current = true;
      setPending(true);
      setError(null);
      try {
        await action();
        return true;
      } catch (caught) {
        setError(describeError(caught));
        return false;
      } finally {
        inFlight.current = false;
        lock?.release();
        setPending(false);
      }
    },
    [lock],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return { pending, error, run, clearError };
}
