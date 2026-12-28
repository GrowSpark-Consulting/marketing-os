'use client';

import type { ConnectedAsset } from '@marketing-os/contracts';
import { useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Modal } from '@/components/ui/modal';

type PageAsset = Extract<ConnectedAsset, { kind: 'page' }>;
type Status = NonNullable<PageAsset['leadWebhookStatus']>;
type Failure = NonNullable<PageAsset['leadWebhookFailure']>;

const BADGES: Readonly<Record<Status, { label: string; tone: BadgeTone }>> = {
  subscribed: { label: 'Leads on', tone: 'success' },
  not_subscribed: { label: 'Leads off', tone: 'neutral' },
  failed: { label: 'Couldn’t turn on leads', tone: 'danger' },
};
const FAILURES: Readonly<Record<Failure, string>> = {
  page_token_missing:
    'Marketing OS has no access to this Page yet. Press “Refresh accounts”, then try again.',
  permission_missing:
    'Facebook says a permission or a role on this Page is missing. Reconnect Facebook, then try again.',
  meta_error: 'Facebook did not accept it. Try again later.',
};

export type PageLeadsCardProps = {
  assets: readonly ConnectedAsset[];
  /** Owner and Admin (`business.settings`); the API checks it too. */
  canEdit: boolean;
  connectionUsable: boolean;
  /** Resolves once the API confirms; the parent then passes the Page as it is now. */
  onChange: (pageId: string, on: boolean) => Promise<void>;
};

/** Whether each Facebook Page in use sends its new leads to this business (Week 3, day 16). */
export function PageLeadsCard({ assets, canEdit, connectionUsable, onChange }: PageLeadsCardProps) {
  const pages = assets.filter(
    (asset): asset is PageAsset => asset.kind === 'page' && asset.selected,
  );
  if (pages.length === 0) return null;
  return (
    <Card>
      <CardHeader
        title="Leads from your Facebook Pages"
        description="Turn leads on so that new leads from your forms arrive here within seconds."
      />
      <ul className="flex flex-col divide-y divide-stroke">
        {pages.map((page) => (
          <PageRow
            key={page.id}
            page={page}
            editable={canEdit && connectionUsable}
            onChange={onChange}
          />
        ))}
      </ul>
      {!canEdit && (
        <p className="mt-2 text-body text-fg-muted">Only an Owner or Admin can change this.</p>
      )}
    </Card>
  );
}

function PageRow({
  page,
  editable,
  onChange,
}: {
  page: PageAsset;
  editable: boolean;
  onChange: PageLeadsCardProps['onChange'];
}) {
  const action = usePendingAction();
  const [confirming, setConfirming] = useState(false);
  const status = page.leadWebhookStatus ?? 'not_subscribed';
  const badge = BADGES[status];
  return (
    <li aria-label={page.name} className="flex flex-col gap-1 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-40 text-body font-semibold text-fg">{page.name}</p>
        <Badge tone={badge.tone}>{badge.label}</Badge>
        {editable &&
          (status === 'subscribed' ? (
            <Button
              size="sm"
              disabled={action.pending}
              onClick={() => {
                setConfirming(true);
              }}
            >
              Turn off
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={action.pending || !page.usable}
              onClick={() => void action.run(() => onChange(page.id, true))}
            >
              {action.pending ? 'Turning on…' : status === 'failed' ? 'Try again' : 'Turn on leads'}
            </Button>
          ))}
      </div>
      {status === 'failed' && (
        <p className="text-small text-danger-fg">
          {FAILURES[page.leadWebhookFailure ?? 'meta_error']}
        </p>
      )}
      {action.error !== null && (
        <p role="alert" className="text-small text-danger-fg">
          {action.error}
        </p>
      )}
      <Modal
        open={confirming}
        onOpenChange={setConfirming}
        size="sm"
        title="Turn leads off?"
        description={`New leads from ${page.name} will no longer arrive in Marketing OS. You can turn them on again.`}
        footer={
          <>
            <Button
              onClick={() => {
                setConfirming(false);
              }}
            >
              Keep on
            </Button>
            <Button
              variant="danger"
              disabled={action.pending}
              onClick={() => {
                setConfirming(false);
                void action.run(() => onChange(page.id, false));
              }}
            >
              Turn off
            </Button>
          </>
        }
      />
    </li>
  );
}
