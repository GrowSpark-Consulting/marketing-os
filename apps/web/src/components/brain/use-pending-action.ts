'use client';

import { useCallback, useRef, useState } from 'react';
import { describeError } from '@/lib/api/errors';

/** What a Brain editor callback may return: nothing, or a promise the editor waits for. */
export type MaybePromise = void | Promise<void>;

/**
 * Runs one async action at a time. A second call while the first is running is ignored (a ref,
 * so it holds even before React re-renders the disabled button): double clicks are safe. A thrown
 * error becomes a sentence for an inline message. `run` resolves true when the action succeeded.
 */
export function usePendingAction() {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (action: () => MaybePromise): Promise<boolean> => {
    if (inFlight.current) return false;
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
      setPending(false);
    }
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return { pending, error, run, clearError };
}
