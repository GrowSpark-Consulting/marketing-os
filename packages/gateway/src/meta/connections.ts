/**
 * The Meta connection of the current business (Week 2 plan day 13; V1 plan 3.1 steps 1–5, 9.7;
 * D13, D23). Used by the API routes (apps/api/src/routes/meta-connection.ts) and the Meta jobs
 * (apps/worker/src/jobs/meta). Works on the business of the current request or job context.
 *
 * Who may do what is checked by the routes (route registry) and, for the token, again by the vault:
 * connect, reconnect and disconnect need the Owner with a recent sign-in, or the system (Meta's
 * callbacks, the token-health job); the AI never changes a connected account.
 *
 * The token exists only in the vault (kind `meta`, external reference = our connection ID, so a
 * reconnect replaces the same secret). It is read from the vault at the moment of a Meta call and
 * never kept, logged or returned.
 *
 * Day 16: a Page that sends its leads here stops doing so (`not_subscribed`, logged, and our app's
 * subscription removed on Meta, best effort) when it is deselected, becomes unusable or gone in a
 * sync, or the connection is disconnected or its access removed. That also frees the Page for
 * another business (one business per Page).
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  META_ASSET_SELECTION_LIMITS,
  META_PERMISSIONS,
  type CompleteMetaConnectionRequest,
  type ConnectedAssetKind,
  type ConnectedAssets,
  type MetaConnection,
  type MetaDefaults,
  type StartMetaConnectionResponse,
  type UpdateAssetSelectionRequest,
  type UpdateMetaDefaultsRequest,
} from '@marketing-os/contracts';
import {
  buildLoginUrl,
  debugToken,
  exchangeCode,
  grantedPermissions,
  MetaApiError,
  readMe,
  readPageToken,
  syncAssets,
  type AssetSnapshot,
  type MetaClient,
  type MetaTokenProblem,
  type TokenFacts,
} from '@marketing-os/connector-meta';
import {
  ConflictError,
  getContext,
  NotFoundError,
  recordActivity,
  ValidationError,
  type TenantDatabase,
} from '@marketing-os/core';
import type { ConnectedAccount, TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction } from '@marketing-os/queue';
import type { Vault } from '@marketing-os/vault';
import { notifyRoles } from '../notifications.js';
import { asSystem } from '../system-context.js';
import { codeExchangeError, connectionNotActive, metaNotConfigured, metaOutage } from './errors.js';
import { metaAssetsSyncJob } from './jobs.js';
import type { ForwarderHub } from './forwarder.js';
import { releaseLeadPagesOnMeta } from './lead-support.js';
import { changeConnectionStatus, scheduleTokenHealth } from './token-health.js';
import { toAssetsView, toConnectionView, toDefaultsView } from './views.js';

/** Who started a sync: Refresh (its job, which clears `syncJobId` when done) or the daily check. */
export type SyncVia = 'refresh' | 'daily';

/** The ad account's "can run ads" facts as last stored, or null for a row from before day 13. */
function runStateOf(
  details: unknown,
): { canRunAds: boolean; cannotRunReason: string | null } | null {
  if (typeof details !== 'object' || details === null) return null;
  const d = details as Record<string, unknown>;
  if (typeof d['canRunAds'] !== 'boolean') return null;
  const reason = d['cannotRunReason'];
  return { canRunAds: d['canRunAds'], cannotRunReason: typeof reason === 'string' ? reason : null };
}

const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/** A connect state is valid this long (D23). */
export const CONNECT_STATE_TTL_MS = 10 * 60 * 1000;
/** Access that ends within this window makes the connection `expiring` (platform default, D23). */
export const EXPIRING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const PROVIDER = 'meta';

export interface MetaConnectionsOptions {
  vault: Vault;
  /** null when this deployment has no Meta app settings: connect answers 503 meta_not_configured. */
  meta: MetaClient | null;
  /** For the system context in which "Facebook no longer accepts this access" is recorded. */
  database: TenantDatabase;
  /** Day 22: on a spoke of a shared Meta app, the hub that hears when a Page is let go. */
  hub?: Pick<ForwarderHub, 'releasePages'>;
  now?: () => Date;
}

export interface MetaConnections {
  get(): Promise<MetaConnection>;
  start(): Promise<StartMetaConnectionResponse>;
  complete(input: CompleteMetaConnectionRequest): Promise<MetaConnection>;
  disconnect(): Promise<MetaConnection>;
  assets(): Promise<ConnectedAssets>;
  updateSelection(input: UpdateAssetSelectionRequest): Promise<ConnectedAssets>;
  defaults(): Promise<MetaDefaults>;
  updateDefaults(input: UpdateMetaDefaultsRequest): Promise<MetaDefaults>;
  /** Queues a sync (Refresh); a sync already queued or running returns its job. */
  refresh(): Promise<{ jobId: string }>;
  /**
   * The sync itself: reads Meta, stores the assets, the ad account checks and the Page tokens. The
   * one code path of Refresh (its job) and the daily check (day 15): unique Meta IDs, so the same
   * rows are updated each time; changes are logged, and Owners are notified only when something
   * changed (an ad account that can no longer run ads, a default that had to be cleared).
   */
  syncAssetsNow(connectionId: string, via?: SyncVia): Promise<'synced' | 'skipped'>;
  /**
   * One or more Meta calls with the business's token (day 17: targeting for campaign drafts). The
   * token is only for the call: never keep, log or return it. 409 `connection_not_active` without a
   * working connection; a token Meta no longer accepts marks the connection `needs_reconnect` (409
   * `meta_reconnect_required`). Other Meta errors come out as `MetaApiError`.
   */
  withMeta<T>(fn: (token: string, client: MetaClient) => Promise<T>): Promise<T>;
  /** The token check (the daily job): validity, expiry, permissions. */
  checkToken(connectionId: string): Promise<'active' | 'expiring' | 'needs_reconnect' | 'skipped'>;
  /**
   * Meta's callbacks, as the system. `access_removed` (deauthorise): the token is deleted from the
   * vault and the connection becomes `needs_reconnect` (reason `access_removed`), defaults
   * cleared, the asset list kept for the reconnect. `data_deletion`: a full disconnect (token,
   * assets and defaults removed; the row kept as `disconnected`).
   */
  disconnectBySystem(
    connectionId: string,
    reason: 'access_removed' | 'data_deletion' | 'business_deletion',
  ): Promise<void>;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function stateInvalid(): ConflictError {
  return new ConflictError('This Facebook sign-in has expired or was already used. Start again.', {
    details: { reason: 'connect_state_invalid' },
  });
}

function earliest(...dates: (Date | null)[]): Date | null {
  const real = dates.filter((d): d is Date => d !== null);
  return real.length === 0 ? null : new Date(Math.min(...real.map((d) => d.getTime())));
}

type Health = {
  status: 'active' | 'expiring' | 'needs_reconnect';
  reconnectReason: ConnectedAccount['reconnectReason'];
};

function healthStatus(missing: readonly string[], accessExpiresAt: Date | null, now: Date): Health {
  if (missing.length > 0)
    return { status: 'needs_reconnect', reconnectReason: 'missing_permissions' };
  if (accessExpiresAt !== null && accessExpiresAt.getTime() <= now.getTime()) {
    return { status: 'needs_reconnect', reconnectReason: 'token_expired' };
  }
  if (accessExpiresAt !== null && accessExpiresAt.getTime() - now.getTime() <= EXPIRING_WINDOW_MS) {
    return { status: 'expiring', reconnectReason: null };
  }
  return { status: 'active', reconnectReason: null };
}

const usable = (
  row: ConnectedAccount | null,
): row is ConnectedAccount & { status: 'active' | 'expiring' } =>
  row !== null && (row.status === 'active' || row.status === 'expiring');

export function createMetaConnections(options: MetaConnectionsOptions): MetaConnections {
  const { vault, meta } = options;
  const now = options.now ?? (() => new Date());

  const db = () => getContext().db;
  const findConnection = () => db().connectedAccount.findFirst({ where: { provider: PROVIDER } });

  async function businessFacts(): Promise<{ currency: string; timezone: string }> {
    const business = await db().business.findFirst({ select: { currency: true, timezone: true } });
    return {
      currency: business?.currency ?? 'INR',
      timezone: business?.timezone ?? 'Asia/Kolkata',
    };
  }

  type LeadPage = { id: string; externalId: string; leadWebhookStatus: string };
  const LEAD_PAGE_SELECT = { id: true, externalId: true, leadWebhookStatus: true } as const;

  /** Pages of this connection that send (or tried to send) their leads here. */
  function leadPages(
    reader: Pick<TenantTransaction, 'connectedAsset'>,
    connectionId: string,
    ids?: readonly string[],
  ): Promise<LeadPage[]> {
    return reader.connectedAsset.findMany({
      where: {
        connectedAccountId: connectionId,
        kind: 'page',
        leadWebhookStatus: { not: 'not_subscribed' },
        ...(ids === undefined ? {} : { id: { in: [...ids] } }),
      },
      select: LEAD_PAGE_SELECT,
    });
  }

  /** Sets these Pages `not_subscribed` (frees them for another business) and logs it. */
  async function markLeadPagesReleased(
    tx: TenantTransaction,
    pages: readonly LeadPage[],
    cause: string,
  ) {
    if (pages.length === 0) return;
    await tx.connectedAsset.updateMany({
      where: { id: { in: pages.map((page) => page.id) } },
      data: {
        leadWebhookStatus: 'not_subscribed',
        leadWebhookFailure: null,
        leadWebhookChangedAt: now(),
      },
    });
    for (const page of pages) {
      await recordActivity(
        'meta.lead_webhook_changed',
        { type: 'connected_asset', id: page.id },
        null,
        { pageExternalId: page.externalId, status: 'not_subscribed', cause },
        tx,
      );
    }
  }

  /** Our app's lead subscription removed on Meta for the Pages that had one (best effort). */
  async function releaseOnMeta(pages: readonly LeadPage[]) {
    const subscribed = pages.filter((page) => page.leadWebhookStatus === 'subscribed');
    if (subscribed.length > 0) {
      await releaseLeadPagesOnMeta(
        meta,
        subscribed.map((page) => page.externalId),
        options.hub,
      );
    }
  }

  /**
   * Stores a sync result in one transaction: assets upserted on their unique Meta ID (the same rows
   * each time, never duplicates), `selected` kept unless the asset became unusable, gone ones removed,
   * defaults that are no longer usable cleared (logged, Owners notified), and each ad account whose
   * "can run ads" changed logged; Owners are notified when a selected one can no longer run ads.
   */
  async function storeSnapshot(
    connection: ConnectedAccount,
    snapshot: AssetSnapshot,
    at: Date,
    via: SyncVia,
  ) {
    const released = await db().$transaction(async (tx) => {
      const businessId = getContext().requireBusinessId();
      const current = await tx.connectedAccount.findFirst({ where: { id: connection.id } });
      if (current === null) return [];
      const existing = await tx.connectedAsset.findMany({
        where: { connectedAccountId: connection.id },
        select: { id: true, kind: true, externalId: true, selected: true, details: true },
      });
      const key = (kind: string, externalId: string) => `${kind}:${externalId}`;
      const before = new Map(existing.map((row) => [key(row.kind, row.externalId), row]));
      const incoming = new Set(snapshot.assets.map((a) => key(a.kind, a.externalId)));
      const goneIds = new Set(
        existing.filter((row) => !incoming.has(key(row.kind, row.externalId))).map((row) => row.id),
      );

      for (const asset of snapshot.assets) {
        const { kind, externalId, name, problems, warnings } = asset;
        const prev = before.get(key(kind, externalId));
        const money =
          asset.kind === 'ad_account'
            ? {
                currency: asset.currency,
                spendCapMinor: asset.spendCapMinor === null ? null : BigInt(asset.spendCapMinor),
                amountSpentMinor:
                  asset.amountSpentMinor === null ? null : BigInt(asset.amountSpentMinor),
              }
            : { currency: null, spendCapMinor: null, amountSpentMinor: null };
        const {
          kind: _k,
          externalId: _e,
          name: _n,
          problems: _p,
          warnings: _w,
          ...rest
        } = asset as unknown as Record<string, unknown>;
        if (asset.kind === 'ad_account') {
          delete rest['currency'];
          delete rest['spendCapMinor'];
          delete rest['amountSpentMinor'];
        }
        const data = {
          name: name.slice(0, 255),
          problems,
          warnings,
          details: rest as object,
          checkedAt: at,
          ...money,
        };
        const row = await tx.connectedAsset.upsert({
          where: { businessId_kind_externalId: { businessId, kind, externalId } },
          create: { businessId, connectedAccountId: connection.id, kind, externalId, ...data },
          // An asset that became unusable is deselected (the selection only holds usable assets).
          update: { ...data, ...(problems.length > 0 ? { selected: false } : {}) },
          select: { id: true },
        });

        if (asset.kind !== 'ad_account' || prev === undefined) continue;
        const was = runStateOf(prev.details);
        if (was === null || was.cannotRunReason === asset.cannotRunReason) continue;
        await recordActivity(
          'meta.ad_account_status_changed',
          { type: 'connected_asset', id: row.id },
          null,
          {
            externalId,
            canRunAds: asset.canRunAds,
            cannotRunReason: asset.cannotRunReason,
            from: was,
          },
          tx,
        );
        if (asset.cannotRunReason !== null && prev.selected) {
          // Owners decide about the account (billing, Meta's review). Only on a change, never daily.
          await notifyRoles(
            ['owner'],
            {
              type: 'meta.ad_account_cannot_run',
              title: 'Your ad account cannot run ads',
              body: [asset.name.slice(0, 100) + ':', asset.metaReasonText, asset.nextStep]
                .filter((part): part is string => part !== null && part !== '')
                .join(' ')
                .slice(0, 1000),
              path: '/settings/connections',
              entity: { type: 'connected_asset', id: row.id },
              dedupeKey: `meta.ad_account_cannot_run:${row.id}:${asset.cannotRunReason}:${utcDay(at)}`,
            },
            tx,
          );
        }
      }

      await tx.connectedAccount.update({
        where: { id: connection.id },
        data: {
          assetsSyncedAt: at,
          // The daily check leaves a Refresh's marker alone: its own job clears it.
          ...(via === 'refresh' ? { syncJobId: null } : {}),
          ...(snapshot.portfolio === null
            ? {}
            : {
                portfolioExternalId: snapshot.portfolio.externalId,
                portfolioName: snapshot.portfolio.name.slice(0, 255),
              }),
        },
      });
      // Pages that can no longer be used (or are gone) stop sending leads here (day 16).
      const unusablePages = new Set(
        snapshot.assets
          .filter((a) => a.kind === 'page' && a.problems.length > 0)
          .map((a) => a.externalId),
      );
      const stopped = (await leadPages(tx, connection.id)).filter(
        (page) => goneIds.has(page.id) || unusablePages.has(page.externalId),
      );
      await markLeadPagesReleased(tx, stopped, 'page_unusable');
      // Before the gone assets are removed: a default pointing at one is cleared first (D12 keys).
      await clearUnusableDefaults(tx, connection.id, { gone: goneIds, notify: true });
      if (goneIds.size > 0) {
        await tx.connectedAsset.deleteMany({ where: { id: { in: [...goneIds] } } });
      }
      return stopped;
    });
    await releaseOnMeta(released);
  }

  /**
   * Clears a default that is no longer selected and usable, or whose asset is gone (D23 day 13).
   * Logged; from a sync (not the member's own selection change) the Owners are notified too.
   */
  async function clearUnusableDefaults(
    tx: TenantTransaction,
    connectionId: string,
    options: { gone?: ReadonlySet<string>; notify: boolean },
  ) {
    const conn = await tx.connectedAccount.findFirst({ where: { id: connectionId } });
    if (conn === null) return;
    const ids = [conn.defaultAdAccountId, conn.defaultPageId].filter(
      (id): id is string => id !== null,
    );
    if (ids.length === 0) return;
    const ok = await tx.connectedAsset.findMany({
      where: { id: { in: ids }, selected: true, problems: { isEmpty: true } },
      select: { id: true },
    });
    const okIds = new Set(ok.map((row) => row.id).filter((id) => options.gone?.has(id) !== true));
    const clear: { defaultAdAccountId?: null; defaultPageId?: null } = {};
    if (conn.defaultAdAccountId !== null && !okIds.has(conn.defaultAdAccountId)) {
      clear.defaultAdAccountId = null;
    }
    if (conn.defaultPageId !== null && !okIds.has(conn.defaultPageId)) clear.defaultPageId = null;
    if (Object.keys(clear).length === 0) return;
    await tx.connectedAccount.update({ where: { id: connectionId }, data: clear });
    await recordActivity(
      'meta.defaults_changed',
      { type: 'connected_account', id: connectionId },
      null,
      { cleared: Object.keys(clear), cause: 'no_longer_usable' },
      tx,
    );
    if (options.notify) {
      const what =
        clear.defaultAdAccountId === null && clear.defaultPageId === null
          ? 'default ad account and default Facebook Page'
          : clear.defaultAdAccountId === null
            ? 'default ad account'
            : 'default Facebook Page';
      await notifyRoles(
        ['owner'],
        {
          type: 'meta.default_cleared',
          title: `The ${what} was cleared`,
          body: `The ${what} can no longer be used on Facebook, so Marketing OS cleared it. Choose another in Connected Accounts.`,
          path: '/settings/connections',
          entity: { type: 'connected_account', id: connectionId },
        },
        tx,
      );
    }
  }

  /** The Page tokens in the vault (kind `meta_page`, external reference = the Page's Meta ID). */
  async function pageSecrets() {
    const found = new Map<string, { id: string; status: string }>();
    let cursor: string | undefined;
    do {
      const page = await vault.list({
        kind: 'meta_page',
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const info of page.data) {
        if (info.status !== 'revoked') found.set(info.externalRef, info);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return found;
  }

  /** Deletes every Page token (crypto-shredding, D13): disconnect and Meta's callbacks. */
  async function revokePageTokens() {
    for (const info of (await pageSecrets()).values()) await vault.revoke(info.id);
  }

  /**
   * The Page token of every usable shared Page (D23 day 15), into the vault only: written when new or
   * changed (no daily re-writes, so no repeated log entries), revoked when the Page is gone. A Page
   * Meta gives no token for (no task on it) is skipped.
   */
  async function syncPageTokens(client: MetaClient, token: string, snapshot: AssetSnapshot) {
    const pageIds = snapshot.assets
      .filter((asset) => asset.kind === 'page' && asset.problems.length === 0)
      .map((asset) => asset.externalId);
    const stored = await pageSecrets();
    for (const pageId of pageIds) {
      let pageToken: string | null;
      try {
        pageToken = await readPageToken(client, token, pageId);
      } catch (error) {
        if (
          error instanceof MetaApiError &&
          (error.kind === 'permission_missing' || error.kind === 'unknown')
        ) {
          continue;
        }
        throw error;
      }
      if (pageToken === null) continue;
      const known = stored.get(pageId);
      if (known !== undefined && (await vault.get(known.id)) === pageToken) continue;
      await vault.put({
        kind: 'meta_page',
        provider: PROVIDER,
        externalRef: pageId,
        value: pageToken,
      });
    }
    const keep = new Set(pageIds);
    for (const [pageId, info] of stored) {
      if (!keep.has(pageId)) await vault.revoke(info.id);
    }
  }

  /** A token problem found during a call: the connection needs a reconnect. */
  async function markTokenProblem(connection: ConnectedAccount, problem: MetaTokenProblem) {
    const at = now();
    await db().$transaction(async (tx) => {
      await changeConnectionStatus(tx, connection.id, 'needs_reconnect');
      await tx.connectedAccount.update({
        where: { id: connection.id },
        data: {
          reconnectReason: problem,
          lastCheckedAt: at,
          syncJobId: null,
        },
      });
      await recordActivity(
        'meta.needs_reconnect',
        { type: 'connected_account', id: connection.id },
        null,
        { reason: problem },
        tx,
      );
    });
    if (connection.secretId !== null) {
      await vault.markStatus(connection.secretId, { status: 'needs_reconnect', checkedAt: at });
    }
  }

  async function withToken<T>(
    connection: ConnectedAccount,
    fn: (token: string, client: MetaClient) => Promise<T>,
  ): Promise<T> {
    if (meta === null) throw metaNotConfigured();
    if (connection.secretId === null) throw connectionNotActive();
    const token = await vault.get(connection.secretId);
    try {
      return await fn(token, meta);
    } catch (error) {
      if (error instanceof MetaApiError && error.kind === 'token_expired') {
        // Meta's news, not a change by the member whose request met it (day 17: an Editor searching
        // places): recorded as the system, like the daily token check. The vault lets only an Owner
        // or the system set a secret's status.
        await asSystem(options.database, () =>
          markTokenProblem(connection, error.info.tokenProblem ?? 'token_invalid'),
        );
        throw new ConflictError('Facebook no longer accepts this connection. Reconnect it.', {
          details: { reason: 'meta_reconnect_required' },
          cause: error,
        });
      }
      throw error;
    }
  }

  async function syncWithToken(
    connection: ConnectedAccount,
    token: string,
    facts: TokenFacts,
    granted: string[],
    clientBusinessId: string | null,
    via: SyncVia,
  ) {
    if (meta === null) throw metaNotConfigured();
    const at = now();
    const snapshot = await syncAssets(meta, {
      token,
      facts,
      clientBusinessId,
      grantedPermissions: granted,
      business: await businessFacts(),
      now: at,
    });
    await storeSnapshot(connection, snapshot, at, via);
    await syncPageTokens(meta, token, snapshot);
  }

  async function queueSync(connection: ConnectedAccount): Promise<string> {
    const ctx = getContext();
    return ctx.db.$transaction(async (tx) => {
      const { jobId } = await enqueueInTransaction(tx, metaAssetsSyncJob, {
        businessId: ctx.requireBusinessId(),
        correlationId: ctx.correlationId,
        ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
        connectionId: connection.id,
      });
      await tx.connectedAccount.update({
        where: { id: connection.id },
        data: { syncJobId: jobId },
      });
      return jobId;
    });
  }

  async function removeConnectionData(
    connection: ConnectedAccount,
    by: { type: 'user' | 'system'; userId: string | null },
    reason: string,
  ) {
    // Lead Pages first, while their rows exist (app token: works without the user's token).
    const pages = await leadPages(db(), connection.id);
    await releaseOnMeta(pages);
    // The tokens next (crypto-shredding, D13): if this fails, nothing else changed.
    if (connection.secretId !== null) await vault.revoke(connection.secretId);
    await revokePageTokens();
    const at = now();
    await db().$transaction(async (tx) => {
      await markLeadPagesReleased(tx, pages, 'disconnected');
      await tx.connectedAccount.update({
        where: { id: connection.id },
        data: {
          status: 'disconnected',
          reconnectReason: null,
          missingPermissions: [],
          secretId: null,
          defaultAdAccountId: null,
          defaultPageId: null,
          syncJobId: null,
          disconnectedAt: at,
          disconnectedByType: by.type,
          disconnectedByUserId: by.userId,
        },
      });
      const removed = await tx.connectedAsset.deleteMany({
        where: { connectedAccountId: connection.id },
      });
      await recordActivity(
        'meta.disconnected',
        { type: 'connected_account', id: connection.id },
        null,
        { reason, assetsRemoved: removed.count },
        tx,
      );
    });
  }

  const service: MetaConnections = {
    async get() {
      return toConnectionView(await findConnection());
    },

    async withMeta(fn) {
      if (meta === null) throw metaNotConfigured();
      const connection = await findConnection();
      if (!usable(connection)) throw connectionNotActive();
      return withToken(connection, fn);
    },

    async start() {
      if (meta === null) throw metaNotConfigured();
      const ctx = getContext();
      const userId = ctx.userId;
      if (userId === undefined) throw new NotFoundError();
      const state = randomBytes(32).toString('base64url');
      const expiresAt = new Date(now().getTime() + CONNECT_STATE_TTL_MS);
      await ctx.db.$transaction(async (tx) => {
        // A new start replaces the business's earlier unused states; used ones older than a day go too.
        await tx.metaConnectState.deleteMany({
          where: {
            OR: [{ usedAt: null }, { usedAt: { lt: new Date(now().getTime() - 86_400_000) } }],
          },
        });
        await tx.metaConnectState.create({
          data: {
            businessId: ctx.requireBusinessId(),
            userId,
            stateHash: sha256Hex(state),
            expiresAt,
          },
        });
      });
      return { url: buildLoginUrl(meta.config, state), expiresAt: expiresAt.toISOString() };
    },

    async complete(input) {
      if (meta === null) throw metaNotConfigured();
      const ctx = getContext();
      const userId = ctx.userId;
      if (userId === undefined) throw stateInvalid();
      const at = now();

      // Single use and race-safe: one UPDATE checks every condition and marks it used.
      const claimed = await ctx.db.metaConnectState.updateMany({
        where: { stateHash: sha256Hex(input.state), usedAt: null, userId, expiresAt: { gt: at } },
        data: { usedAt: at },
      });
      if (claimed.count !== 1) throw stateInvalid();

      // Meta, before anything is written: the code, the token's facts, the granted permissions.
      let token: string;
      try {
        token = (await exchangeCode(meta, input.code)).accessToken;
      } catch (error) {
        throw codeExchangeError(error);
      }
      let facts: TokenFacts;
      let granted: string[];
      let me: { id: string; clientBusinessId: string | null };
      try {
        facts = await debugToken(meta, token);
        granted = await grantedPermissions(meta, token);
        me = await readMe(meta, token);
      } catch (error) {
        throw codeExchangeError(error);
      }
      if (!facts.isValid || (facts.appId !== null && facts.appId !== meta.config.appId)) {
        throw codeExchangeError(new Error('token not valid for this app'));
      }

      const missing = META_PERMISSIONS.filter((permission) => !granted.includes(permission));
      const accessExpiresAt = earliest(facts.expiresAt, facts.dataAccessExpiresAt);
      const health = healthStatus(missing, accessExpiresAt, at);

      let row = await findConnection();
      const wasConnected = row !== null && row.connectedAt !== null;
      if (row === null) {
        try {
          row = await ctx.db.connectedAccount.create({
            data: {
              businessId: ctx.requireBusinessId(),
              provider: PROVIDER,
              status: 'needs_reconnect',
              reconnectReason: 'token_invalid',
            },
          });
        } catch {
          row = await findConnection();
          if (row === null) throw stateInvalid();
        }
      }

      // The token goes into the vault only (Owner + recent sign-in checked again by the vault).
      const secret = await vault.put({
        kind: 'meta',
        provider: PROVIDER,
        externalRef: row.id,
        value: token,
        expiresAt: accessExpiresAt,
      });
      if (health.status !== 'active') {
        await vault.markStatus(secret.id, {
          status: health.status === 'expiring' ? 'expiring' : 'needs_reconnect',
          checkedAt: at,
          expiresAt: accessExpiresAt,
        });
      }

      const externalUserIds = [
        ...new Set([me.id, facts.userId].filter((id): id is string => id !== null)),
      ];
      const rowId = row.id;
      row = await ctx.db.$transaction(async (tx) => {
        const updated = await tx.connectedAccount.update({
          where: { id: rowId },
          data: {
            ...health,
            missingPermissions: missing,
            externalUserIds,
            ...(me.clientBusinessId === null ? {} : { portfolioExternalId: me.clientBusinessId }),
            secretId: secret.id,
            connectedByUserId: userId,
            connectedAt: at,
            accessExpiresAt,
            lastCheckedAt: at,
            disconnectedAt: null,
            disconnectedByType: null,
            disconnectedByUserId: null,
            syncJobId: null,
          },
        });
        await recordActivity(
          wasConnected ? 'meta.reconnected' : 'meta.connected',
          { type: 'connected_account', id: updated.id },
          null,
          { status: health.status, missingPermissions: missing },
          tx,
        );
        await scheduleTokenHealth(tx, updated.id, at);
        return updated;
      });

      // The assets the client chose (V1 plan 3.1 step 4). If Meta is slow now, a job finishes it.
      try {
        await syncWithToken(row, token, facts, granted, me.clientBusinessId, 'refresh');
      } catch (error) {
        if (!(error instanceof MetaApiError)) throw error;
        if (error.kind === 'token_expired') {
          await markTokenProblem(row, error.info.tokenProblem ?? 'token_invalid');
        } else {
          await queueSync(row);
        }
      }
      return toConnectionView(await findConnection());
    },

    async disconnect() {
      const ctx = getContext();
      const row = await findConnection();
      if (row === null || row.status === 'disconnected') return toConnectionView(row);
      await removeConnectionData(row, { type: 'user', userId: ctx.userId ?? null }, 'owner');
      return toConnectionView(await findConnection());
    },

    async disconnectBySystem(connectionId, reason) {
      const row = await db().connectedAccount.findFirst({ where: { id: connectionId } });
      if (row === null || row.status === 'disconnected') return;
      if (reason !== 'access_removed') {
        await removeConnectionData(row, { type: 'system', userId: null }, reason);
        return;
      }
      if (row.secretId === null && row.reconnectReason === 'access_removed') return;
      const pages = await leadPages(db(), row.id);
      await releaseOnMeta(pages);
      if (row.secretId !== null) await vault.revoke(row.secretId);
      await revokePageTokens();
      await db().$transaction(async (tx) => {
        await markLeadPagesReleased(tx, pages, 'access_removed');
        await changeConnectionStatus(tx, row.id, 'needs_reconnect');
        await tx.connectedAccount.update({
          where: { id: row.id },
          data: {
            reconnectReason: 'access_removed',
            secretId: null,
            defaultAdAccountId: null,
            defaultPageId: null,
            syncJobId: null,
            lastCheckedAt: now(),
          },
        });
        await recordActivity(
          'meta.needs_reconnect',
          { type: 'connected_account', id: row.id },
          null,
          { reason: 'access_removed' },
          tx,
        );
      });
    },

    async assets() {
      const connection = await findConnection();
      const rows =
        connection === null
          ? []
          : await db().connectedAsset.findMany({ where: { connectedAccountId: connection.id } });
      return toAssetsView(connection, rows);
    },

    async updateSelection(input) {
      const connection = await findConnection();
      if (!usable(connection)) throw connectionNotActive();
      const rows = await db().connectedAsset.findMany({
        where: { connectedAccountId: connection.id },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const counts = new Map<ConnectedAssetKind, number>();
      const issues: { path: string; code: string; message: string }[] = [];
      input.assetIds.forEach((id, i) => {
        const row = byId.get(id);
        if (row === undefined) {
          issues.push({
            path: `assetIds.${String(i)}`,
            code: 'unknown_asset',
            message: 'Unknown asset.',
          });
          return;
        }
        if (row.problems.length > 0) {
          issues.push({
            path: `assetIds.${String(i)}`,
            code: 'asset_not_usable',
            message: 'This asset cannot be used.',
          });
        }
        counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
      });
      for (const [kind, count] of counts) {
        if (count > META_ASSET_SELECTION_LIMITS[kind]) {
          issues.push({
            path: 'assetIds',
            code: 'too_many_selected',
            message: `At most ${String(META_ASSET_SELECTION_LIMITS[kind])} ${kind} can be selected.`,
          });
        }
      }
      if (issues.length > 0) {
        throw new ValidationError('The selection is invalid.', { details: { issues } });
      }
      const selected = new Set(input.assetIds);
      const deselectedLeadPages = (await leadPages(db(), connection.id)).filter(
        (page) => !selected.has(page.id),
      );
      await db().$transaction(async (tx) => {
        await markLeadPagesReleased(tx, deselectedLeadPages, 'deselected');
        await tx.connectedAsset.updateMany({
          where: { connectedAccountId: connection.id, id: { notIn: [...selected] } },
          data: { selected: false },
        });
        if (selected.size > 0) {
          await tx.connectedAsset.updateMany({
            where: { connectedAccountId: connection.id, id: { in: [...selected] } },
            data: { selected: true },
          });
        }
        await recordActivity(
          'meta.assets_selected',
          { type: 'connected_account', id: connection.id },
          null,
          { assetIds: [...selected] },
          tx,
        );
        await clearUnusableDefaults(tx, connection.id, { notify: false });
      });
      await releaseOnMeta(deselectedLeadPages);
      return service.assets();
    },

    async defaults() {
      return toDefaultsView(await findConnection());
    },

    async updateDefaults(input) {
      const connection = await findConnection();
      if (!usable(connection)) throw connectionNotActive();
      const issues: { path: string; code: string; message: string }[] = [];
      const check = async (
        path: 'adAccountId' | 'pageId',
        id: string | null,
        kind: ConnectedAssetKind,
      ) => {
        if (id === null) return;
        const row = await db().connectedAsset.findFirst({
          where: { id, connectedAccountId: connection.id },
        });
        if (row === null) issues.push({ path, code: 'unknown_asset', message: 'Unknown asset.' });
        else if (row.kind !== kind)
          issues.push({ path, code: 'wrong_kind', message: `Not a ${kind}.` });
        else if (!row.selected) {
          issues.push({ path, code: 'not_selected', message: 'Select this asset first.' });
        } else if (row.problems.length > 0) {
          issues.push({ path, code: 'asset_not_usable', message: 'This asset cannot be used.' });
        }
      };
      await check('adAccountId', input.adAccountId, 'ad_account');
      await check('pageId', input.pageId, 'page');
      if (issues.length > 0) {
        throw new ValidationError('The defaults are invalid.', { details: { issues } });
      }
      const updated = await db().$transaction(async (tx) => {
        const row = await tx.connectedAccount.update({
          where: { id: connection.id },
          data: { defaultAdAccountId: input.adAccountId, defaultPageId: input.pageId },
        });
        await recordActivity(
          'meta.defaults_changed',
          { type: 'connected_account', id: connection.id },
          null,
          {
            adAccountId: input.adAccountId,
            pageId: input.pageId,
            from: { adAccountId: connection.defaultAdAccountId, pageId: connection.defaultPageId },
          },
          tx,
        );
        return row;
      });
      return toDefaultsView(updated);
    },

    async refresh() {
      const connection = await findConnection();
      if (!usable(connection)) throw connectionNotActive();
      if (meta === null) throw metaNotConfigured();
      if (connection.syncJobId !== null) return { jobId: connection.syncJobId };
      return { jobId: await queueSync(connection) };
    },

    async syncAssetsNow(connectionId, via = 'refresh') {
      const connection = await db().connectedAccount.findFirst({ where: { id: connectionId } });
      if (!usable(connection)) {
        if (via === 'refresh' && connection !== null && connection.syncJobId !== null) {
          await db().connectedAccount.update({
            where: { id: connection.id },
            data: { syncJobId: null },
          });
        }
        return 'skipped';
      }
      await withToken(connection, async (token, client) => {
        const facts = await debugToken(client, token);
        const granted = await grantedPermissions(client, token);
        await syncWithToken(connection, token, facts, granted, connection.portfolioExternalId, via);
      });
      return 'synced';
    },

    async checkToken(connectionId) {
      const connection = await db().connectedAccount.findFirst({ where: { id: connectionId } });
      if (
        connection === null ||
        connection.status === 'disconnected' ||
        connection.secretId === null
      ) {
        return 'skipped';
      }
      if (meta === null) return 'skipped';
      const at = now();
      const token = await vault.get(connection.secretId);
      let facts: TokenFacts;
      let granted: string[];
      try {
        facts = await debugToken(meta, token);
        granted = facts.isValid ? await grantedPermissions(meta, token) : [];
      } catch (error) {
        if (error instanceof MetaApiError && error.kind === 'token_expired') {
          await markTokenProblem(connection, error.info.tokenProblem ?? 'token_invalid');
          return 'needs_reconnect';
        }
        const outage = error instanceof MetaApiError ? metaOutage(error) : null;
        throw outage ?? error;
      }
      const accessExpiresAt = earliest(facts.expiresAt, facts.dataAccessExpiresAt);
      const missing = META_PERMISSIONS.filter((p) => !granted.includes(p));
      const health: Health = facts.isValid
        ? healthStatus(missing, accessExpiresAt, at)
        : {
            status: 'needs_reconnect',
            reconnectReason: facts.errorSubcode === 463 ? 'token_expired' : 'token_invalid',
          };
      await db().$transaction(async (tx) => {
        await changeConnectionStatus(tx, connection.id, health.status);
        await tx.connectedAccount.update({
          where: { id: connection.id },
          data: { ...health, missingPermissions: missing, accessExpiresAt, lastCheckedAt: at },
        });
        if (
          health.status !== connection.status ||
          health.reconnectReason !== connection.reconnectReason
        ) {
          await recordActivity(
            health.status === 'needs_reconnect' ? 'meta.needs_reconnect' : 'meta.token_checked',
            { type: 'connected_account', id: connection.id },
            null,
            { status: health.status, reason: health.reconnectReason, from: connection.status },
            tx,
          );
        }
      });
      await vault.markStatus(connection.secretId, {
        status: health.status,
        checkedAt: at,
        expiresAt: accessExpiresAt,
      });
      return health.status;
    },
  };
  return service;
}
