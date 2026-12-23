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
} from '@marketing-os/core';
import type { ConnectedAccount, TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction } from '@marketing-os/queue';
import type { Vault } from '@marketing-os/vault';
import { codeExchangeError, connectionNotActive, metaNotConfigured, metaOutage } from './errors.js';
import { metaAssetsSyncJob } from './jobs.js';
import { scheduleTokenHealth } from './token-health.js';
import { toAssetsView, toConnectionView, toDefaultsView } from './views.js';

/** A connect state is valid this long (D23). */
export const CONNECT_STATE_TTL_MS = 10 * 60 * 1000;
/** Access that ends within this window makes the connection `expiring` (platform default, D23). */
export const EXPIRING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const PROVIDER = 'meta';

export interface MetaConnectionsOptions {
  vault: Vault;
  /** null when this deployment has no Meta app settings: connect answers 503 meta_not_configured. */
  meta: MetaClient | null;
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
  /** The sync itself (the job): reads Meta, stores the assets and the ad account checks. */
  syncAssetsNow(connectionId: string): Promise<'synced' | 'skipped'>;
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
    reason: 'access_removed' | 'data_deletion',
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

  /** Stores a sync result: new assets added, known ones updated (keeping `selected`), gone ones removed. */
  async function storeSnapshot(connection: ConnectedAccount, snapshot: AssetSnapshot, at: Date) {
    await db().$transaction(async (tx) => {
      const existing = await tx.connectedAsset.findMany({
        where: { connectedAccountId: connection.id },
        select: { id: true, kind: true, externalId: true },
      });
      const key = (kind: string, externalId: string) => `${kind}:${externalId}`;
      const incoming = new Set(snapshot.assets.map((a) => key(a.kind, a.externalId)));
      const gone = existing.filter((row) => !incoming.has(key(row.kind, row.externalId)));
      const goneIds = new Set(gone.map((row) => row.id));
      const current = await tx.connectedAccount.findFirst({ where: { id: connection.id } });
      if (current === null) return;

      for (const asset of snapshot.assets) {
        const { kind, externalId, name, problems, warnings } = asset;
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
        const found = await tx.connectedAsset.findFirst({
          where: { kind, externalId },
          select: { id: true, selected: true },
        });
        if (found === null) {
          await tx.connectedAsset.create({
            data: {
              businessId: getContext().requireBusinessId(),
              connectedAccountId: connection.id,
              kind,
              externalId,
              ...data,
            },
          });
        } else {
          // An asset that became unusable is deselected (the selection only holds usable assets).
          await tx.connectedAsset.update({
            where: { id: found.id },
            data: { ...data, selected: found.selected && problems.length === 0 },
          });
        }
      }

      await tx.connectedAccount.update({
        where: { id: connection.id },
        data: {
          assetsSyncedAt: at,
          syncJobId: null,
          ...(snapshot.portfolio === null
            ? {}
            : {
                portfolioExternalId: snapshot.portfolio.externalId,
                portfolioName: snapshot.portfolio.name.slice(0, 255),
              }),
          ...(current.defaultAdAccountId !== null && goneIds.has(current.defaultAdAccountId)
            ? { defaultAdAccountId: null }
            : {}),
          ...(current.defaultPageId !== null && goneIds.has(current.defaultPageId)
            ? { defaultPageId: null }
            : {}),
        },
      });
      if (gone.length > 0) {
        await tx.connectedAsset.deleteMany({ where: { id: { in: [...goneIds] } } });
      }
      await clearUnusableDefaults(tx, connection.id);
    });
  }

  /** Clears a default that is no longer selected and usable (D23 day 13). */
  async function clearUnusableDefaults(tx: TenantTransaction, connectionId: string) {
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
    const okIds = new Set(ok.map((row) => row.id));
    const clear: { defaultAdAccountId?: null; defaultPageId?: null } = {};
    if (conn.defaultAdAccountId !== null && !okIds.has(conn.defaultAdAccountId)) {
      clear.defaultAdAccountId = null;
    }
    if (conn.defaultPageId !== null && !okIds.has(conn.defaultPageId)) clear.defaultPageId = null;
    if (Object.keys(clear).length > 0) {
      await tx.connectedAccount.update({ where: { id: connectionId }, data: clear });
      await recordActivity(
        'meta.defaults_changed',
        { type: 'connected_account', id: connectionId },
        null,
        { cleared: Object.keys(clear), cause: 'no_longer_usable' },
        tx,
      );
    }
  }

  /** A token problem found during a call: the connection needs a reconnect. */
  async function markTokenProblem(connection: ConnectedAccount, problem: MetaTokenProblem) {
    const at = now();
    await db().$transaction(async (tx) => {
      await tx.connectedAccount.update({
        where: { id: connection.id },
        data: {
          status: 'needs_reconnect',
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
        await markTokenProblem(connection, error.info.tokenProblem ?? 'token_invalid');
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
    await storeSnapshot(connection, snapshot, at);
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
    // The token first (crypto-shredding, D13): if this fails, nothing else changed.
    if (connection.secretId !== null) await vault.revoke(connection.secretId);
    const at = now();
    await db().$transaction(async (tx) => {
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
        await syncWithToken(row, token, facts, granted, me.clientBusinessId);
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
      if (reason === 'data_deletion') {
        await removeConnectionData(row, { type: 'system', userId: null }, reason);
        return;
      }
      if (row.secretId === null && row.reconnectReason === 'access_removed') return;
      if (row.secretId !== null) await vault.revoke(row.secretId);
      await db().$transaction(async (tx) => {
        await tx.connectedAccount.update({
          where: { id: row.id },
          data: {
            status: 'needs_reconnect',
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
      await db().$transaction(async (tx) => {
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
        await clearUnusableDefaults(tx, connection.id);
      });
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

    async syncAssetsNow(connectionId) {
      const connection = await db().connectedAccount.findFirst({ where: { id: connectionId } });
      if (!usable(connection)) {
        if (connection !== null && connection.syncJobId !== null) {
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
        await syncWithToken(connection, token, facts, granted, connection.portfolioExternalId);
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
