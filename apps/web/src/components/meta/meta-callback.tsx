'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { describeError } from '@/lib/api/errors';
import type { MetaCallbackParams } from './meta-model';

export type MetaCallbackProps = {
  /** From readMetaCallback(window.location.search), read once by the page. */
  params: MetaCallbackParams;
  /**
   * Sends the code and state to the API, which checks the state and exchanges the code on the
   * server. Resolves once the API confirms the connection was saved. Never log its arguments.
   */
  onComplete: (code: string, state: string) => Promise<void>;
  /** Back to Settings → Connected accounts. */
  onBack: () => void;
  /** Start Connect with Facebook again (a used state cannot be sent twice). */
  onStartAgain?: (() => void) | undefined;
};

type Phase = { status: 'working' } | { status: 'done' } | { status: 'failed'; message: string };

/**
 * The page Facebook sends the browser back to. It passes the code and state on, exactly once,
 * and says "connected" only after the API confirms it.
 */
export function MetaCallback({ params, onComplete, onBack, onStartAgain }: MetaCallbackProps) {
  const [phase, setPhase] = useState<Phase>({ status: 'working' });
  // One-time: the state is single use, and React may run effects twice in development.
  const sent = useRef(false);

  useEffect(() => {
    if (params.kind !== 'complete' || sent.current) return;
    sent.current = true;
    onComplete(params.code, params.state).then(
      () => {
        setPhase({ status: 'done' });
      },
      (error: unknown) => {
        setPhase({ status: 'failed', message: describeError(error) });
      },
    );
  }, [params, onComplete]);

  return (
    <Card className="flex flex-col gap-4" aria-labelledby="meta-callback-title">
      <h2 id="meta-callback-title" className="text-subtitle font-semibold text-fg">
        Connect with Facebook
      </h2>
      <CallbackBody params={params} phase={phase} />
      <div className="flex flex-wrap gap-2">
        {params.kind === 'complete' && phase.status === 'working' ? null : (
          <>
            {onStartAgain && showStartAgain(params, phase) && (
              <Button variant="primary" onClick={onStartAgain}>
                Try connecting again
              </Button>
            )}
            <Button
              variant={phase.status === 'done' && params.kind === 'complete' ? 'primary' : 'subtle'}
              onClick={onBack}
            >
              Back to Connected accounts
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}

function showStartAgain(params: MetaCallbackParams, phase: Phase): boolean {
  if (params.kind === 'complete') return phase.status === 'failed';
  if (params.kind === 'missing_business') return false;
  return true;
}

function CallbackBody({ params, phase }: { params: MetaCallbackParams; phase: Phase }) {
  switch (params.kind) {
    case 'cancelled':
      return (
        <p role="status" className="text-body text-fg-muted">
          You closed Facebook before finishing, so nothing was connected.
        </p>
      );
    case 'denied':
      return (
        <p role="alert" className="text-body text-danger-fg">
          Facebook did not connect your account, so nothing was connected. Try again, or come back
          later.
        </p>
      );
    case 'invalid':
      return (
        <p role="alert" className="text-body text-danger-fg">
          This page was opened without the details Facebook sends, so nothing was connected. Start
          from Connected accounts.
        </p>
      );
    case 'missing_business':
      return (
        <p role="alert" className="text-body text-danger-fg">
          Please start the connection again from Settings → Connected accounts.
        </p>
      );
    case 'complete':
      if (phase.status === 'working') {
        return (
          <p role="status" className="text-body text-fg-muted">
            Finishing the connection… Keep this page open.
          </p>
        );
      }
      if (phase.status === 'failed') {
        return (
          <p role="alert" className="text-body text-danger-fg">
            The connection was not saved. {phase.message}
          </p>
        );
      }
      return (
        <p role="status" className="text-body text-success">
          Facebook is connected. Check the accounts and Pages Marketing OS will use.
        </p>
      );
  }
}
