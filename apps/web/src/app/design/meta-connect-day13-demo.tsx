'use client';

import { useCallback, useState } from 'react';
import {
  MetaAssetPicker,
  MetaCallback,
  MetaConnectionCard,
  NOT_CONNECTED,
  readMetaCallback,
  type MetaAsset,
  type MetaAssetKindOption,
  type MetaCallbackParams,
  type MetaConnection,
} from '@/components/meta';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { ApiRequestError } from '@/lib/api/errors';

// SAMPLE DATA for design review only. Nothing here talks to Facebook, the API or a token. The Meta
// contract is Developer A's and pending (apps/web/docs/contract-requests/meta-connect-and-assets.md);
// every connection, account and result below is simulated in this page and is not real.

const BUSINESS = { locale: 'en-IN', timezone: 'Asia/Kolkata' };

const KINDS: readonly MetaAssetKindOption[] = [
  { kind: 'ad_account', label: 'Ad accounts', singular: 'Ad account', multiple: false },
  { kind: 'page', label: 'Facebook Pages', singular: 'Facebook Page', multiple: true },
  {
    kind: 'instagram_account',
    label: 'Instagram accounts',
    singular: 'Instagram account',
    multiple: true,
  },
  { kind: 'pixel', label: 'Pixels', singular: 'Pixel', multiple: false },
];

const SAMPLE_ASSETS: readonly MetaAsset[] = [
  {
    id: 'act_sample_1',
    kind: 'ad_account',
    name: 'Sample Clinic Ads',
    detail: 'INR · Active',
    unavailableReason: null,
  },
  {
    id: 'act_sample_2',
    kind: 'ad_account',
    name: 'Sample Festive Ads',
    detail: 'INR · Active',
    unavailableReason: null,
  },
  {
    id: 'act_sample_3',
    kind: 'ad_account',
    name: 'Sample Old Account',
    detail: 'INR',
    unavailableReason: 'Facebook has disabled this ad account.',
  },
  {
    id: 'page_sample_1',
    kind: 'page',
    name: 'Sample Smile Clinic',
    detail: null,
    unavailableReason: null,
  },
  {
    id: 'page_sample_2',
    kind: 'page',
    name: 'Sample Smile Clinic Kids',
    detail: null,
    unavailableReason: null,
  },
  {
    id: 'ig_sample_1',
    kind: 'instagram_account',
    name: '@sample.smileclinic',
    detail: null,
    unavailableReason: null,
  },
];

const SAMPLE_CONNECTED: MetaConnection = {
  status: 'active',
  portfolioName: 'Sample Smile Portfolio',
  connectedByName: 'Sample Owner',
  connectedAt: '2026-12-17T05:00:00.000Z',
  expiresAt: '2027-02-15T05:00:00.000Z',
  lastCheckedAt: '2026-12-17T06:00:00.000Z',
  reconnectReason: null,
  missingPermissions: [],
  disconnectedAt: null,
  disconnectedByName: null,
};

type Scenario = 'not_connected' | 'active' | 'expiring' | 'missing' | 'invalid' | 'disconnected';
const SCENARIOS: readonly { value: Scenario; label: string; connection: MetaConnection }[] = [
  { value: 'not_connected', label: 'Not connected', connection: NOT_CONNECTED },
  { value: 'active', label: 'Connected', connection: SAMPLE_CONNECTED },
  {
    value: 'expiring',
    label: 'Ends soon',
    connection: { ...SAMPLE_CONNECTED, status: 'expiring', expiresAt: '2026-12-22T05:00:00.000Z' },
  },
  {
    value: 'missing',
    label: 'Missing permissions',
    connection: {
      ...SAMPLE_CONNECTED,
      status: 'needs_reconnect',
      reconnectReason: 'missing_permissions',
      missingPermissions: ['leads_retrieval', 'pages_manage_ads'],
    },
  },
  {
    value: 'invalid',
    label: 'Not accepted',
    connection: {
      ...SAMPLE_CONNECTED,
      status: 'needs_reconnect',
      reconnectReason: 'token_invalid',
    },
  },
  {
    value: 'disconnected',
    label: 'Disconnected',
    connection: {
      ...NOT_CONNECTED,
      status: 'disconnected',
      disconnectedAt: '2026-12-16T10:00:00.000Z',
    },
  },
];

type Role = 'owner' | 'admin' | 'editor' | 'viewer';
const ROLES: readonly { value: Role; label: string }[] = [
  { value: 'owner', label: 'Owner' },
  { value: 'admin', label: 'Admin' },
  { value: 'editor', label: 'Editor' },
  { value: 'viewer', label: 'Viewer' },
];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const sampleError = (message: string) =>
  new ApiRequestError({ status: 503, code: 'SERVICE_UNAVAILABLE', message, requestId: null });

export function MetaConnectDay13Demo() {
  const [role, setRole] = useState<Role>('owner');
  const [connection, setConnection] = useState<MetaConnection>(NOT_CONNECTED);
  const [failConnect, setFailConnect] = useState(false);
  const [failCallback, setFailCallback] = useState(false);
  const [returns, setReturns] = useState(0);
  const [cancelRelogin, setCancelRelogin] = useState(false);
  const [failSave, setFailSave] = useState(false);
  const [noAssets, setNoAssets] = useState(false);
  const [saved, setSaved] = useState<readonly string[]>([]);
  // The simulated return from Facebook's window.
  const [callback, setCallback] = useState<MetaCallbackParams | null>(null);
  const [offerReturn, setOfferReturn] = useState(false);

  const isOwner = role === 'owner';
  const usable = connection.status === 'active' || connection.status === 'expiring';

  const onConnect = useCallback(async () => {
    setOfferReturn(false);
    setCallback(null);
    await wait(700);
    if (cancelRelogin) {
      throw Object.assign(new Error('Sample: re-login cancelled'), {
        code: 'reverification_cancelled',
      });
    }
    if (failConnect) throw sampleError('Sample failure');
    // A real start sends the browser to Facebook; here the page offers a simulated return.
    setOfferReturn(true);
  }, [cancelRelogin, failConnect]);

  const onComplete = useCallback(
    async (_code: string, _state: string) => {
      await wait(1200);
      if (failCallback) throw sampleError('Sample failure');
      setConnection(SAMPLE_CONNECTED);
      return SAMPLE_CONNECTED;
    },
    [failCallback],
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <p className="self-start rounded-md bg-warning-tint px-2 py-1 text-caption text-warning-fg">
          Sample data: simulated in this page. No Facebook, API or token is used, and nothing is
          really connected.
        </p>
        <ChipGroup label="View as">
          {ROLES.map(({ value, label }) => (
            <Chip
              key={value}
              label={label}
              selected={role === value}
              onSelectedChange={() => {
                setRole(value);
              }}
            />
          ))}
        </ChipGroup>
        <ChipGroup label="Connection">
          {SCENARIOS.map((scenario) => (
            <Chip
              key={scenario.value}
              label={scenario.label}
              selected={connection === scenario.connection}
              onSelectedChange={() => {
                setConnection(scenario.connection);
                setCallback(null);
                setOfferReturn(false);
              }}
            />
          ))}
        </ChipGroup>
        <ChipGroup label="Simulate">
          <Chip label="Start fails" selected={failConnect} onSelectedChange={setFailConnect} />
          <Chip label="Callback fails" selected={failCallback} onSelectedChange={setFailCallback} />
          <Chip
            label="Re-login cancelled"
            selected={cancelRelogin}
            onSelectedChange={setCancelRelogin}
          />
          <Chip label="Save fails" selected={failSave} onSelectedChange={setFailSave} />
          <Chip label="Nothing shared" selected={noAssets} onSelectedChange={setNoAssets} />
        </ChipGroup>
      </div>

      <MetaConnectionCard
        state={{ status: 'ready', connection }}
        canManage={isOwner}
        onConnect={onConnect}
        onDisconnect={async () => {
          await wait(800);
          setConnection({
            ...NOT_CONNECTED,
            status: 'disconnected',
            disconnectedAt: new Date().toISOString(),
          });
          setSaved([]);
        }}
        business={BUSINESS}
      />

      {offerReturn && callback === null && (
        <div
          role="group"
          aria-label="Simulated Facebook window"
          className="flex flex-col gap-3 rounded-md border border-dashed border-stroke-strong p-4"
        >
          <p className="text-body text-fg">
            <Badge tone="warning">Sample</Badge> Facebook’s window would open here. Choose how it
            returns:
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              onClick={() => {
                // Sample values only: a real code and state come from Facebook's redirect.
                setReturns((count) => count + 1);
                setCallback(readMetaCallback('?code=sample-code&state=sample-state'));
              }}
            >
              Return with a code
            </Button>
            <Button
              onClick={() => {
                setReturns((count) => count + 1);
                setCallback(readMetaCallback('?error=access_denied&error_reason=user_denied'));
              }}
            >
              Cancel on Facebook
            </Button>
          </div>
        </div>
      )}

      {callback && (
        <MetaCallback
          // A new simulated return starts a fresh callback page.
          key={returns}
          params={callback}
          onComplete={onComplete}
          onBack={() => {
            setCallback(null);
            setOfferReturn(false);
          }}
          onStartAgain={() => {
            setCallback(null);
          }}
        />
      )}

      {usable ? (
        <MetaAssetPicker
          state={{ status: 'ready', assets: noAssets ? [] : SAMPLE_ASSETS }}
          kinds={KINDS}
          saved={saved}
          canEdit={isOwner}
          onSave={async (ids) => {
            await wait(800);
            if (failSave) throw sampleError('Sample failure');
            setSaved(ids);
          }}
          onReconnect={() => {
            void onConnect();
          }}
          locale={BUSINESS.locale}
        />
      ) : (
        <p className="text-body text-fg-muted">
          The account picker appears once Facebook is connected and working.
        </p>
      )}
    </div>
  );
}
