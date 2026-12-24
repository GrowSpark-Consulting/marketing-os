'use client';

import { useAuth } from '@clerk/nextjs';
import {
  hasPermission,
  type ConnectedAssets,
  type MetaConnection as ContractMetaConnection,
  type MetaDefaults,
} from '@marketing-os/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import {
  AdAccountHealthCard,
  DEFAULT_META_ASSET_KINDS,
  MetaAssetPicker,
  adAccountHealth,
  MetaConnectionCard,
  isUsable,
  toMetaAssetView,
  toMetaConnectionView,
  type MetaAsset,
  type MetaAssetsState,
  type MetaConnectionState,
} from '@/components/meta';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { describeError } from '@/lib/api/errors';
import { useReverifiedAction } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';

export const META_CONNECT_BUSINESS_STORAGE_KEY = 'mos.meta-connect.businessId';

/** While a refresh runs, the assets are read again this often, for at most REFRESH_MAX_MS. */
export const REFRESH_POLL_MS = 2_000;
export const REFRESH_MAX_MS = 120_000;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export function ConnectionsPage() {
  const { getToken } = useAuth();
  const api = useMemo(() => createConnectionsEndpoints(() => getToken()), [getToken]);

  const { business } = useBusiness();
  const businessId = business.id;
  const isOwner = hasPermission(business.role, 'business.owner');
  const canRefresh = hasPermission(business.role, 'business.settings');

  const [connState, setConnState] = useState<MetaConnectionState>({ status: 'loading' });
  const [assetsState, setAssetsState] = useState<MetaAssetsState>({ status: 'loading' });
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [rawAssets, setRawAssets] = useState<ConnectedAssets | null>(null);
  const [defaults, setDefaults] = useState<MetaDefaults>({ adAccountId: null, pageId: null });
  const [defaultsSaving, setDefaultsSaving] = useState(false);
  const [defaultsError, setDefaultsError] = useState<string | null>(null);
  const [defaultsSaved, setDefaultsSaved] = useState(false);
  const refreshAbort = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      refreshAbort.current?.abort();
    },
    [],
  );

  const applyConnection = useCallback((raw: ContractMetaConnection) => {
    setConnState({ status: 'ready', connection: toMetaConnectionView(raw) });
  }, []);

  const applyAssets = useCallback((raw: ConnectedAssets) => {
    const viewAssets: MetaAsset[] = raw.assets.map(toMetaAssetView);
    setAssetsState({ status: 'ready', assets: viewAssets });
    setSavedIds(raw.assets.filter((a) => a.selected).map((a) => a.id));
    setSyncedAt(raw.syncedAt);
    setSyncing(raw.syncing);
    setRawAssets(raw);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setConnState({ status: 'loading' });
      setAssetsState({ status: 'loading' });
      try {
        const [conn, assets, loadedDefaults] = await Promise.all([
          api.getMetaConnection(businessId, controller.signal),
          api.getMetaAssets(businessId, controller.signal),
          api.getMetaDefaults(businessId, controller.signal).catch(() => ({
            adAccountId: null,
            pageId: null,
          })),
        ]);
        if (controller.signal.aborted) return;
        applyConnection(conn);
        applyAssets(assets);
        setDefaults(loadedDefaults);
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = describeError(error);
        const onRetry = () => {
          setReloadTick((n) => n + 1);
        };
        setConnState({ status: 'error', message, onRetry });
        setAssetsState({ status: 'error', message, onRetry });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [api, applyAssets, applyConnection, businessId, reloadTick]);

  const startAction = useReverifiedAction(async () => {
    const { url } = await api.startMetaConnection(businessId);
    try {
      window.sessionStorage.setItem(META_CONNECT_BUSINESS_STORAGE_KEY, businessId);
    } catch {
      // sessionStorage unavailable: callback page handles missing businessId cleanly.
    }
    window.location.assign(url);
  });

  const disconnectAction = useReverifiedAction(async () => {
    const updated = await api.disconnectMetaConnection(businessId);
    applyConnection(updated);
    setAssetsState({ status: 'ready', assets: [] });
    setSavedIds([]);
    setSyncedAt(null);
    setSyncing(false);
    setRawAssets(null);
    setDefaults({ adAccountId: null, pageId: null });
  });

  const saveSelectionAction = useReverifiedAction(async (assetIds: readonly string[]) => {
    const updated = await api.updateMetaAssetSelection(businessId, {
      assetIds: [...assetIds],
    });
    applyAssets(updated);
    const refreshedDefaults = await api.getMetaDefaults(businessId).catch(() => defaults);
    setDefaults(refreshedDefaults);
  });

  const handleSaveDefaults = async () => {
    setDefaultsSaving(true);
    setDefaultsError(null);
    setDefaultsSaved(false);
    try {
      const saved = await api.updateMetaDefaults(businessId, defaults);
      setDefaults(saved);
      setDefaultsSaved(true);
    } catch (error) {
      setDefaultsError(describeError(error));
    } finally {
      setDefaultsSaving(false);
    }
  };

  // The refresh job runs on the server; the assets say `syncing` until it ends, so they are read
  // again until it is false (contract: "poll until false"), or for at most two minutes.
  const handleRefresh = async () => {
    refreshAbort.current?.abort();
    const controller = new AbortController();
    refreshAbort.current = controller;
    // A function, so the check is read again after each await.
    const stopped = () => controller.signal.aborted;
    setRefreshError(null);
    setSyncing(true);
    try {
      await api.refreshMetaAssets(businessId);
      const started = Date.now();
      for (;;) {
        const updated = await api.getMetaAssets(businessId, controller.signal);
        if (stopped()) return;
        applyAssets(updated);
        if (!updated.syncing) return;
        if (Date.now() - started >= REFRESH_MAX_MS) {
          setRefreshError('The refresh is taking longer than usual. Check back in a few minutes.');
          return;
        }
        await sleep(REFRESH_POLL_MS, controller.signal);
        if (stopped()) return;
      }
    } catch (error) {
      if (stopped()) return;
      setSyncing(false);
      setRefreshError(describeError(error));
    }
  };

  const health = useMemo(
    () =>
      rawAssets === null
        ? null
        : adAccountHealth(rawAssets, { currency: business.currency, timezone: business.timezone }),
    [rawAssets, business.currency, business.timezone],
  );

  const showAssets =
    connState.status === 'ready' &&
    (isUsable(connState.connection.status) || connState.connection.status === 'needs_reconnect');

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-title-2 font-semibold text-fg">Connected accounts</h1>
        <p className="text-body text-fg-muted">
          Manage your business&apos;s Facebook and Instagram connection and choose which accounts
          Marketing OS uses.
        </p>
      </div>

      <MetaConnectionCard
        state={connState}
        canManage={isOwner}
        onConnect={() => startAction()}
        onDisconnect={() => disconnectAction()}
        business={{ locale: business.locale, timezone: business.timezone }}
      />

      {showAssets && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-fg-subtle">
            <span>
              {syncedAt
                ? `Last synced ${formatDateTime(syncedAt, {
                    locale: business.locale,
                    timezone: business.timezone,
                  })}`
                : 'Not synced yet'}
            </span>
            {canRefresh && (
              <Button
                variant="subtle"
                disabled={syncing}
                onClick={() => {
                  void handleRefresh();
                }}
              >
                {syncing ? 'Refreshing…' : 'Refresh accounts'}
              </Button>
            )}
          </div>
          {refreshError && (
            <p role="alert" className="text-body text-danger-fg">
              {refreshError}
            </p>
          )}
          {health !== null && <AdAccountHealthCard health={health} />}
          {rawAssets !== null &&
            (() => {
              const selectableAccounts = rawAssets.assets.filter(
                (a) => a.kind === 'ad_account' && a.selected && a.usable,
              );
              const selectablePages = rawAssets.assets.filter(
                (a) => a.kind === 'page' && a.selected && a.usable,
              );
              if (selectableAccounts.length === 0 && selectablePages.length === 0) return null;
              return (
                <Card className="flex flex-col gap-4" aria-labelledby="meta-defaults-title">
                  <CardHeader
                    className="mb-0"
                    title={<span id="meta-defaults-title">Default accounts</span>}
                    description="Used automatically when creating a new campaign."
                  />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Select
                      label="Default ad account"
                      value={defaults.adAccountId ?? ''}
                      disabled={!canRefresh || defaultsSaving}
                      onChange={(event) => {
                        const value = event.target.value;
                        setDefaultsSaved(false);
                        setDefaults((prev) => ({
                          ...prev,
                          adAccountId: value === '' ? null : value,
                        }));
                      }}
                    >
                      <option value="">None</option>
                      {selectableAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </Select>
                    <Select
                      label="Default Facebook Page"
                      value={defaults.pageId ?? ''}
                      disabled={!canRefresh || defaultsSaving}
                      onChange={(event) => {
                        const value = event.target.value;
                        setDefaultsSaved(false);
                        setDefaults((prev) => ({
                          ...prev,
                          pageId: value === '' ? null : value,
                        }));
                      }}
                    >
                      <option value="">None</option>
                      {selectablePages.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  {defaultsError && (
                    <p role="alert" className="text-body text-danger-fg">
                      {defaultsError}
                    </p>
                  )}
                  {defaultsSaved && (
                    <p role="status" className="text-body text-success">
                      Defaults saved.
                    </p>
                  )}
                  {canRefresh && (
                    <div>
                      <Button
                        variant="secondary"
                        disabled={defaultsSaving}
                        onClick={() => {
                          void handleSaveDefaults();
                        }}
                      >
                        {defaultsSaving ? 'Saving…' : 'Save defaults'}
                      </Button>
                    </div>
                  )}
                </Card>
              );
            })()}
          <MetaAssetPicker
            state={assetsState}
            kinds={DEFAULT_META_ASSET_KINDS}
            saved={savedIds}
            canEdit={isOwner}
            onSave={(ids) => saveSelectionAction(ids)}
            onReconnect={
              isOwner
                ? () => {
                    void startAction();
                  }
                : undefined
            }
            locale={business.locale}
          />
        </div>
      )}
    </div>
  );
}
