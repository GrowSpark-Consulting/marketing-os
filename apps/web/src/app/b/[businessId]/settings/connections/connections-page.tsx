'use client';

import { useAuth } from '@clerk/nextjs';
import {
  hasPermission,
  type ConnectedAssets,
  type MetaConnection as ContractMetaConnection,
  type UpdateMetaDefaultsRequest,
} from '@marketing-os/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SpendLimitCard } from '@/components/ads/spend-limit-card';
import { useBusiness } from '@/components/business/business-context';
import {
  AdAccountHealthCard,
  DEFAULT_META_ASSET_KINDS,
  MetaAssetPicker,
  MetaConnectionCard,
  MetaDefaultsCard,
  PageLeadsCard,
  adAccountHealth,
  isUsable,
  toMetaAssetView,
  toMetaConnectionView,
  type MetaAssetsState,
  type MetaConnectionState,
  type MetaDefaultsState,
} from '@/components/meta';
import { Button } from '@/components/ui/button';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { describeError } from '@/lib/api/errors';
import { useApi, useReverifiedAction } from '@/lib/api/hooks';
import { waitForJob, type JobPollState } from '@/lib/api/jobs';
import { formatDateTime } from '@/lib/format';

export const META_CONNECT_BUSINESS_STORAGE_KEY = 'mos.meta-connect.businessId';

/** A sync this page did not start has no job ID here, so the list is read again this often. */
export const SYNC_POLL_MS = 3_000;

const STILL_RUNNING =
  'The refresh is taking longer than usual. It continues in the background; check back in a few minutes.';
const NOT_FINISHED = 'The last refresh did not finish, so this list may be out of date. Try again.';

/** What to tell the user when the refresh job did not complete; null when it did. */
function refreshProblem(job: JobPollState): string | null {
  switch (job.status) {
    case 'failed':
      return NOT_FINISHED;
    case 'timed_out':
      return STILL_RUNNING;
    case 'error':
      return describeError(job.error);
    default:
      return null;
  }
}

export function ConnectionsPage() {
  const { getToken } = useAuth();
  const api = useMemo(() => createConnectionsEndpoints(() => getToken()), [getToken]);
  const { getJob } = useApi();

  const { business } = useBusiness();
  const businessId = business.id;
  const isOwner = hasPermission(business.role, 'business.owner');
  const canManageSettings = hasPermission(business.role, 'business.settings');

  const [connState, setConnState] = useState<MetaConnectionState>({ status: 'loading' });
  const [assetsState, setAssetsState] = useState<MetaAssetsState>({ status: 'loading' });
  const [defaultsState, setDefaultsState] = useState<MetaDefaultsState>({ status: 'loading' });
  const [rawAssets, setRawAssets] = useState<ConnectedAssets | null>(null);
  /** This page is following a refresh it started. */
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const refreshAbort = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      refreshAbort.current?.abort();
    },
    [businessId],
  );

  const applyConnection = useCallback((raw: ContractMetaConnection) => {
    setConnState({ status: 'ready', connection: toMetaConnectionView(raw) });
  }, []);

  const applyAssets = useCallback((raw: ConnectedAssets) => {
    setAssetsState({ status: 'ready', assets: raw.assets.map(toMetaAssetView) });
    setRawAssets(raw);
  }, []);

  // On its own: a failed load must never look like "no defaults", because saving replaces both.
  const loadDefaults = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const defaults = await api.getMetaDefaults(businessId, signal);
        if (!signal?.aborted) setDefaultsState({ status: 'ready', defaults });
      } catch (error) {
        if (signal?.aborted) return;
        setDefaultsState({ status: 'error', message: describeError(error) });
      }
    },
    [api, businessId],
  );

  /**
   * After a sync: it can end the connection (a dead token) and clear a default, so all three are
   * read again.
   */
  const reload = useCallback(
    async (signal: AbortSignal): Promise<ConnectedAssets> => {
      const [connection, assets] = await Promise.all([
        api.getMetaConnection(businessId, signal),
        api.getMetaAssets(businessId, signal),
        loadDefaults(signal),
      ]);
      if (!signal.aborted) {
        applyConnection(connection);
        applyAssets(assets);
      }
      return assets;
    },
    [api, applyAssets, applyConnection, businessId, loadDefaults],
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setConnState({ status: 'loading' });
      setAssetsState({ status: 'loading' });
      setDefaultsState({ status: 'loading' });
      setRefreshError(null);
      try {
        await reload(controller.signal);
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
  }, [reload, reloadTick]);

  // A sync is running that this page did not start (right after connecting, or another member's
  // refresh): read the list again until it ends (contract: "poll until false").
  const followOther = rawAssets?.syncing === true && !refreshing && refreshError === null;
  const syncedAtBefore = rawAssets?.syncedAt ?? null;
  useEffect(() => {
    if (!followOther) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      reload(controller.signal).then(
        (assets) => {
          if (controller.signal.aborted || assets.syncing) return;
          // Ended without a new sync time: it failed.
          if (assets.syncedAt === syncedAtBefore) setRefreshError(NOT_FINISHED);
        },
        (error: unknown) => {
          if (!controller.signal.aborted) setRefreshError(describeError(error));
        },
      );
    }, SYNC_POLL_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `rawAssets` is new after every read, which starts the next wait.
  }, [followOther, rawAssets, reload, syncedAtBefore]);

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
    refreshAbort.current?.abort();
    setRefreshing(false);
    setRefreshError(null);
    applyConnection(updated);
    applyAssets({ syncedAt: null, syncing: false, assets: [] });
    setDefaultsState({ status: 'ready', defaults: { adAccountId: null, pageId: null } });
  });

  const saveSelectionAction = useReverifiedAction(async (assetIds: readonly string[]) => {
    applyAssets(await api.updateMetaAssetSelection(businessId, { assetIds: [...assetIds] }));
    // Deselecting an account clears it as a default.
    await loadDefaults();
  });

  const handleSaveDefaults = async (defaults: UpdateMetaDefaultsRequest) => {
    const saved = await api.updateMetaDefaults(businessId, defaults);
    setDefaultsState({ status: 'ready', defaults: saved });
  };

  const handleLeadWebhook = async (pageId: string, on: boolean) => {
    const page = await api.setLeadWebhook(businessId, pageId, on);
    setRawAssets(
      (current) =>
        current && {
          ...current,
          assets: current.assets.map((asset) => (asset.id === page.id ? page : asset)),
        },
    );
  };

  // The API answers with the job that is already running, if there is one, so pressing Refresh again
  // follows the same job.
  const handleRefresh = async () => {
    refreshAbort.current?.abort();
    const controller = new AbortController();
    refreshAbort.current = controller;
    const { signal } = controller;
    // A function, so the check is read again after each await.
    const stopped = () => signal.aborted;
    setRefreshError(null);
    setRefreshing(true);
    try {
      const { jobId } = await api.refreshMetaAssets(businessId, signal);
      const job = await waitForJob((pollSignal) => getJob(businessId, jobId, pollSignal), signal);
      if (stopped()) return;
      setRefreshError(refreshProblem(job));
      await reload(signal);
    } catch (error) {
      if (!stopped()) setRefreshError(describeError(error));
    } finally {
      if (!stopped()) setRefreshing(false);
    }
  };

  const health = useMemo(
    () =>
      rawAssets === null
        ? null
        : adAccountHealth(rawAssets, {
            currency: business.currency,
            timezone: business.timezone,
            locale: business.locale,
          }),
    [rawAssets, business.currency, business.timezone, business.locale],
  );
  const savedIds = useMemo(
    () => (rawAssets?.assets ?? []).filter((asset) => asset.selected).map((asset) => asset.id),
    [rawAssets],
  );
  const syncedAt = rawAssets?.syncedAt ?? null;
  const syncing = refreshing || followOther;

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
              {syncedAt !== null
                ? `Last synced ${formatDateTime(syncedAt, {
                    locale: business.locale,
                    timezone: business.timezone,
                  })}`
                : 'Not synced yet'}
            </span>
            {canManageSettings && isUsable(connState.connection.status) && (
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
          {health !== null && <AdAccountHealthCard health={health} business={business} />}
          {(rawAssets?.assets ?? [])
            .filter((asset) => asset.kind === 'ad_account' && asset.selected)
            .map((account) => (
              <SpendLimitCard
                key={account.id}
                businessId={businessId}
                adAccountId={account.id}
                showAccount
              />
            ))}
          <MetaDefaultsCard
            state={defaultsState}
            assets={rawAssets?.assets ?? []}
            canEdit={canManageSettings}
            connectionUsable={isUsable(connState.connection.status)}
            onSave={handleSaveDefaults}
            onRetry={() => {
              setDefaultsState({ status: 'loading' });
              void loadDefaults();
            }}
          />
          <PageLeadsCard
            assets={rawAssets?.assets ?? []}
            canEdit={canManageSettings}
            connectionUsable={isUsable(connState.connection.status)}
            onChange={handleLeadWebhook}
          />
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
