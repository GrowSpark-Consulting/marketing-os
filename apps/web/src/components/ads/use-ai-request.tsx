'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { useAiUsage } from '@/components/ai/ai-usage-context';
import { describeError, moduleConflictReason } from '@/lib/api/errors';
import { newIdempotencyKey } from '@/lib/api/hooks';

/**
 * One AI request at a time for the wizard: every click gets its own Idempotency-Key, and a second
 * click while one runs does nothing. The fields beside it stay usable whatever happens.
 */
export function useAiRequest() {
  const usage = useAiUsage();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const run = async (request: (key: string) => Promise<void>): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      await request(newIdempotencyKey());
      usage.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  return { pending, error, run };
}

/** Why AI could not help, and where to go when the Business Brain is still empty. */
export function AiRequestError({ error, businessId }: { error: unknown; businessId: string }) {
  if (error === null) return null;
  return (
    <p role="alert" className="text-body text-danger-fg">
      {describeError(error)}{' '}
      {moduleConflictReason(error) === 'brain_too_empty' && (
        <Link href={`/b/${businessId}/brain` as Route} className="font-semibold underline">
          Open the Business Brain
        </Link>
      )}
    </p>
  );
}
