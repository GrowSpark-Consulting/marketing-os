'use client';

import type { Campaign } from '@marketing-os/contracts';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { billingPageUrl, loadMetaSdk, openPaymentWindow } from './meta-payment-window';

export type CampaignPaymentProps = {
  adAccount: Campaign['adAccount'];
  /** Something is being sent: the button waits. */
  busy: boolean;
  checking: boolean;
  /** The last check found nothing. */
  notFound: boolean;
  onCheck: () => void;
};

/** Adding a payment method in Meta's own window, then asking the server to look again. */
export function CampaignPayment({
  adAccount,
  busy,
  checking,
  notFound,
  onCheck,
}: CampaignPaymentProps) {
  const sdk = useRef<Awaited<ReturnType<typeof loadMetaSdk>>>(null);
  const stopWaiting = useRef<(() => void) | null>(null);
  /** The window may close much later: then the newest callback counts. */
  const check = useRef(onCheck);
  useEffect(() => {
    check.current = onCheck;
  });
  useEffect(() => {
    // Before the click: a window that does not follow a click at once is blocked.
    void loadMetaSdk().then((loaded) => {
      sdk.current = loaded;
    });
    return () => {
      stopWaiting.current?.();
    };
  }, []);

  const billingPage = billingPageUrl(adAccount.externalId);
  return (
    <Card>
      <CardHeader
        title="Payment method"
        description={`For the ad account ${adAccount.name} (${adAccount.externalId}). You type your card details on Facebook: Marketing OS never sees them.`}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => {
            stopWaiting.current?.();
            stopWaiting.current = openPaymentWindow(sdk.current, adAccount.externalId, () => {
              check.current();
            });
          }}
        >
          Add a payment method
        </Button>
        <Button disabled={busy} aria-busy={checking || undefined} onClick={onCheck}>
          {checking ? 'Checking…' : 'Check again'}
        </Button>
      </div>
      <p role="status" className="mt-3 text-body text-fg">
        {notFound &&
          !checking &&
          'Facebook does not show a payment method yet. It can take a minute after you add one.'}
      </p>
      {billingPage !== null && (
        <p className="mt-1 text-caption text-fg-subtle">
          The window does not open?{' '}
          <a
            href={billingPage}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-brand hover:text-brand-hover"
          >
            Open the billing page in Ads Manager
          </a>{' '}
          and check again afterwards.
        </p>
      )}
    </Card>
  );
}
