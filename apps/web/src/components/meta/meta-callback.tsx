'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ApiRequestError, describeError, needsReverification } from '@/lib/api/errors';
import {
  isUsable,
  permissionLabel,
  type MetaCallbackParams,
  type MetaConnection,
} from './meta-model';

export type MetaCallbackProps = {
  /** From readMetaCallback(window.location.search), read once by the page. */
  params: MetaCallbackParams;
  /**
   * Sends the code and state to the API, which checks the state and exchanges the code on the
   * server. Resolves with the saved connection, which can still need a reconnect (a permission was
   * not granted). Never log its arguments.
   */
  onComplete: (code: string, state: string) => Promise<MetaConnection>;
  /** Back to Settings → Connected accounts. */
  onBack: () => void;
  /** Start Connect with Facebook again (a used state cannot be sent twice). */
  onStartAgain?: (() => void) | undefined;
};

type Phase =
  | { status: 'working' }
  | { status: 'done'; connection: MetaConnection }
  /** Refused before the state was read, so the same code and state still work. */
  | { status: 'unverified' }
  /** No answer: it may or may not have been saved. */
  | { status: 'unknown' }
  | { status: 'failed'; message: string };

function phaseOf(error: unknown): Phase {
  if (needsReverification(error)) return { status: 'unverified' };
  if (error instanceof ApiRequestError && error.code === 'NETWORK_ERROR') {
    return { status: 'unknown' };
  }
  return { status: 'failed', message: describeError(error) };
}

/**
 * The page Facebook sends the browser back to. It passes the code and state on once, and again only
 * when the API asked for a sign-in first (the state is not used up then). It says "connected" only
 * after the API confirms a working connection.
 */
export function MetaCallback({ params, onComplete, onBack, onStartAgain }: MetaCallbackProps) {
  const [phase, setPhase] = useState<Phase>({ status: 'working' });
  // One-time: the state is single use, and React may run effects twice in development.
  const sent = useRef(false);

  const complete = useCallback(() => {
    if (params.kind !== 'complete') return;
    onComplete(params.code, params.state).then(
      (connection) => {
        setPhase({ status: 'done', connection });
      },
      (error: unknown) => {
        setPhase(phaseOf(error));
      },
    );
  }, [params, onComplete]);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    complete();
  }, [complete]);

  return (
    <Card className="flex flex-col gap-4" aria-labelledby="meta-callback-title">
      <h2 id="meta-callback-title" className="text-subtitle font-semibold text-fg">
        Connect with Facebook
      </h2>
      <CallbackBody params={params} phase={phase} />
      <div className="flex flex-wrap gap-2">
        {params.kind === 'complete' && phase.status === 'working' ? null : (
          <>
            {params.kind === 'complete' && phase.status === 'unverified' && (
              <Button
                variant="primary"
                onClick={() => {
                  setPhase({ status: 'working' });
                  complete();
                }}
              >
                Confirm it is you
              </Button>
            )}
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
  if (params.kind === 'complete') {
    return (
      phase.status === 'failed' || (phase.status === 'done' && !isUsable(phase.connection.status))
    );
  }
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
      if (phase.status === 'unverified') {
        return (
          <p role="alert" className="text-body text-danger-fg">
            Facebook is not connected yet. Please confirm it is you to finish.
          </p>
        );
      }
      if (phase.status === 'unknown') {
        return (
          <p role="alert" className="text-body text-danger-fg">
            We lost the connection to Marketing OS before it answered. Go back to Connected accounts
            to see whether Facebook is connected.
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
      if (!isUsable(phase.connection.status)) {
        return <NotUsable connection={phase.connection} />;
      }
      return (
        <p role="status" className="text-body text-success">
          Facebook is connected. Check the accounts and Pages Marketing OS will use.
        </p>
      );
  }
}

/** Saved, but Marketing OS cannot use it: usually a permission was left out on Facebook. */
function NotUsable({ connection }: { connection: MetaConnection }) {
  if (connection.missingPermissions.length === 0) {
    return (
      <p role="alert" className="text-body text-danger-fg">
        Facebook answered, but the connection does not work yet. Try connecting again.
      </p>
    );
  }
  return (
    <div role="alert" className="flex flex-col gap-1 text-body text-danger-fg">
      <p>Facebook did not allow everything Marketing OS needs. Connect again and allow:</p>
      <ul className="list-disc ps-5">
        {connection.missingPermissions.map((name) => (
          <li key={name}>{permissionLabel(name)}</li>
        ))}
      </ul>
    </div>
  );
}
