'use client';

import { useState } from 'react';
import { META_CONNECT_INTRO } from '@marketing-os/contracts';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Modal } from '@/components/ui/modal';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { ApiRequestError } from '@/lib/api/errors';
import { isReverificationCancelled } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';
import { isUsable, permissionLabel, statusBadge, type MetaConnection } from './meta-model';

export type MetaConnectionState =
  | { status: 'loading' }
  | { status: 'error'; message: string; onRetry: () => void }
  | { status: 'ready'; connection: MetaConnection };

export type MetaConnectionCardProps = {
  state: MetaConnectionState;
  /**
   * Owner only (D2, CLAUDE.md rule 12). Others see the status and who can change it. The API
   * checks the role and the recent sign-in again; this only hides the buttons.
   */
  canManage: boolean;
  /**
   * Starts Connect with Facebook (also used to reconnect). The parent asks the API for Meta's
   * login address, with a recent-sign-in check (useReverifiedAction), and sends the browser there.
   * It resolves once the browser is on its way; the card never reports a connection itself.
   */
  onConnect: () => Promise<void>;
  /** Disconnects. Resolves once the API confirms; the parent then passes the new state. */
  onDisconnect: () => Promise<void>;
  business: { locale: string; timezone: string };
};

/** Re-verification closed by the user reads like the API's own "confirm it is you" refusal. */
async function withReverification(action: () => Promise<void>) {
  try {
    await action();
  } catch (error) {
    if (!isReverificationCancelled(error)) throw error;
    throw new ApiRequestError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Please confirm it is you to continue.',
      details: { reason: 'reauth_required' },
      requestId: null,
    });
  }
}

/** Settings → Connected accounts: the Facebook (Meta) connection. */
export function MetaConnectionCard({
  state,
  canManage,
  onConnect,
  onDisconnect,
  business,
}: MetaConnectionCardProps) {
  const badge = state.status === 'ready' ? statusBadge(state.connection.status) : null;
  return (
    <Card aria-labelledby="meta-connection-title" className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title={<span id="meta-connection-title">Facebook and Instagram</span>}
        description="Run Facebook and Instagram ads, read your Pages and collect leads. You sign in on Facebook; Marketing OS never sees your password."
      />
      {/* Below the heading, not beside it, so the text keeps its width on a phone. */}
      {badge && (
        <Badge tone={badge.tone} className="self-start">
          {badge.label}
        </Badge>
      )}
      {state.status === 'loading' && (
        <SkeletonGroup label="Loading the Facebook connection…" className="flex flex-col gap-2">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-1/2" />
        </SkeletonGroup>
      )}
      {state.status === 'error' && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="text-body text-danger-fg">
            {state.message}
          </p>
          <Button onClick={state.onRetry}>Try again</Button>
        </div>
      )}
      {state.status === 'ready' && (
        <ConnectionBody
          connection={state.connection}
          canManage={canManage}
          onConnect={onConnect}
          onDisconnect={onDisconnect}
          business={business}
        />
      )}
    </Card>
  );
}

function ConnectionBody({
  connection,
  canManage,
  onConnect,
  onDisconnect,
  business,
}: Omit<MetaConnectionCardProps, 'state'> & { connection: MetaConnection }) {
  const connect = usePendingAction();
  const [confirming, setConfirming] = useState(false);
  const when = (iso: string) => formatDateTime(iso, business);
  const connected = connection.status !== 'not_connected' && connection.status !== 'disconnected';

  const startConnect = () => {
    void connect.run(() => withReverification(onConnect));
  };

  return (
    <div className="flex flex-col gap-4">
      <StatusMessage connection={connection} when={when} />

      {connected && (
        <dl className="grid gap-x-6 gap-y-2 text-body sm:grid-cols-2">
          {connection.portfolioName && (
            <Detail label="Business portfolio" value={connection.portfolioName} />
          )}
          {connection.connectedByName && (
            <Detail label="Connected by" value={connection.connectedByName} />
          )}
          {connection.connectedAt && (
            <Detail label="Connected on" value={when(connection.connectedAt)} />
          )}
          {connection.expiresAt && (
            <Detail label="Access ends" value={when(connection.expiresAt)} />
          )}
          {connection.lastCheckedAt && (
            <Detail label="Last checked" value={when(connection.lastCheckedAt)} />
          )}
        </dl>
      )}

      {connect.error && (
        <p role="alert" className="text-body text-danger-fg">
          {connect.error}
        </p>
      )}

      {canManage ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={isUsable(connection.status) ? 'secondary' : 'primary'}
              disabled={connect.pending}
              onClick={startConnect}
            >
              {connect.pending ? 'Opening Facebook…' : connectLabel(connection, connect.error)}
            </Button>
            {connected && (
              <Button
                variant="subtle"
                disabled={connect.pending}
                onClick={() => {
                  setConfirming(true);
                }}
              >
                Disconnect
              </Button>
            )}
          </div>
          <p className="text-caption text-fg-subtle">
            For your security, you may be asked to confirm it is you first.
          </p>
        </div>
      ) : (
        <p className="text-body text-fg-muted">Only an Owner can connect or change Facebook.</p>
      )}

      <DisconnectDialog
        open={confirming}
        onOpenChange={setConfirming}
        portfolioName={connection.portfolioName}
        onDisconnect={onDisconnect}
      />
    </div>
  );
}

function connectLabel(connection: MetaConnection, failed: string | null): string {
  if (failed) return 'Try again';
  switch (connection.status) {
    case 'not_connected':
      return 'Connect with Facebook';
    case 'disconnected':
      return 'Connect again';
    default:
      return 'Reconnect';
  }
}

function StatusMessage({
  connection,
  when,
}: {
  connection: MetaConnection;
  when: (iso: string) => string;
}) {
  switch (connection.status) {
    case 'not_connected':
      return (
        <div className="flex flex-col gap-2 text-body text-fg-muted">
          <p className="font-medium text-fg">{META_CONNECT_INTRO.canDoHeading}</p>
          <ul className="list-disc space-y-1 ps-5">
            {META_CONNECT_INTRO.canDo.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="text-caption text-fg-subtle">{META_CONNECT_INTRO.footnote}</p>
        </div>
      );
    case 'active':
      return null;
    case 'expiring':
      return (
        <p role="status" className="text-body text-warning-fg">
          Facebook access ends
          {connection.expiresAt ? ` on ${when(connection.expiresAt)}` : ' soon'}. Reconnect to keep
          ads and lead collection running.
        </p>
      );
    case 'disconnected':
      return (
        <p className="text-body text-fg-muted">
          Disconnected{connection.disconnectedAt ? ` on ${when(connection.disconnectedAt)}` : ''}.
          Nothing was deleted on Facebook. Connect again to use it here.
        </p>
      );
    case 'needs_reconnect':
      if (connection.missingPermissions.length > 0) {
        return (
          <div role="alert" className="flex flex-col gap-1 text-body text-danger-fg">
            <p>Facebook did not allow everything Marketing OS needs. Reconnect and allow:</p>
            <ul className="list-disc ps-5">
              {connection.missingPermissions.map((name) => (
                <li key={name}>{permissionLabel(name)}</li>
              ))}
            </ul>
          </div>
        );
      }
      if (connection.reconnectReason === 'token_expired') {
        return (
          <p role="alert" className="text-body text-danger-fg">
            Facebook access expired. Reconnect to keep ads and lead collection working.
          </p>
        );
      }
      if (connection.reconnectReason === 'access_removed') {
        return (
          <p role="alert" className="text-body text-danger-fg">
            Access was removed on Facebook. Reconnect to use it here again.
          </p>
        );
      }
      return (
        <p role="alert" className="text-body text-danger-fg">
          Facebook no longer accepts this connection, for example after a password change or when
          access ran out. Reconnect to use it again.
        </p>
      );
  }
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-caption text-fg-subtle">{label}</dt>
      <dd className="text-fg">{value}</dd>
    </div>
  );
}

function DisconnectDialog({
  open,
  onOpenChange,
  portfolioName,
  onDisconnect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  portfolioName: string | null;
  onDisconnect: () => Promise<void>;
}) {
  const action = usePendingAction();
  const close = (next: boolean) => {
    if (action.pending) return;
    action.clearError();
    onOpenChange(next);
  };
  return (
    <Modal
      open={open}
      onOpenChange={close}
      title="Disconnect Facebook?"
      description={`Marketing OS will disconnect ${portfolioName ?? 'this business portfolio'}. Nothing is deleted on Facebook — running campaigns keep running and spending until you pause them in Ads Manager first. You can connect again later.`}
      footer={
        <>
          <Button
            variant="subtle"
            disabled={action.pending}
            onClick={() => {
              close(false);
            }}
          >
            Keep connected
          </Button>
          <Button
            variant="danger"
            disabled={action.pending}
            onClick={() => {
              void action
                .run(() => withReverification(onDisconnect))
                .then((done) => {
                  if (done) onOpenChange(false);
                });
            }}
          >
            {action.pending ? 'Disconnecting…' : 'Disconnect'}
          </Button>
        </>
      }
    >
      {action.error && (
        <p role="alert" className="text-body text-danger-fg">
          {action.error}
        </p>
      )}
    </Modal>
  );
}
