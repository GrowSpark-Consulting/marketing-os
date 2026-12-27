/**
 * Rows → contract shapes (contracts shared/connections.ts). Never a token, token type, Meta user ID
 * or the granted-scopes string.
 */
import {
  CONNECTED_ASSET_KINDS,
  LEAD_WEBHOOK_FAILURES,
  type ConnectedAsset as ConnectedAssetView,
  type ConnectedAssets,
  type MetaConnection,
  type MetaDefaults,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { ConnectedAccount, ConnectedAsset } from '@marketing-os/db';
import { z } from 'zod';

export const NOT_CONNECTED: MetaConnection = Object.freeze({
  provider: 'meta',
  status: 'not_connected',
  reconnectReason: null,
  missingPermissions: [],
  portfolio: null,
  connectedBy: null,
  connectedAt: null,
  accessExpiresAt: null,
  lastCheckedAt: null,
  disconnectedAt: null,
  disconnectedBy: null,
});

const iso = (date: Date | null) => date?.toISOString() ?? null;

async function nameOf(userId: string | null): Promise<string | null> {
  if (userId === null) return null;
  const member = await getContext().db.membership.findFirst({
    where: { userId },
    select: { user: { select: { name: true, email: true } } },
  });
  return member === null ? null : (member.user.name ?? member.user.email);
}

export async function toConnectionView(row: ConnectedAccount | null): Promise<MetaConnection> {
  if (row === null) return NOT_CONNECTED;
  const connected = row.status !== 'disconnected';
  return {
    provider: 'meta',
    status: row.status,
    reconnectReason: row.status === 'needs_reconnect' ? (row.reconnectReason ?? null) : null,
    missingPermissions:
      row.status === 'needs_reconnect' && row.reconnectReason === 'missing_permissions'
        ? (row.missingPermissions as MetaConnection['missingPermissions'])
        : [],
    portfolio:
      connected && row.portfolioExternalId !== null
        ? {
            externalId: row.portfolioExternalId,
            name: row.portfolioName ?? row.portfolioExternalId,
          }
        : null,
    connectedBy:
      connected && row.connectedByUserId !== null
        ? { type: 'user', userId: row.connectedByUserId, name: await nameOf(row.connectedByUserId) }
        : null,
    connectedAt: connected ? iso(row.connectedAt) : null,
    accessExpiresAt: connected ? iso(row.accessExpiresAt) : null,
    lastCheckedAt: connected ? iso(row.lastCheckedAt) : null,
    disconnectedAt: connected ? null : iso(row.disconnectedAt),
    disconnectedBy:
      connected || row.disconnectedByType === null
        ? null
        : {
            type: row.disconnectedByType,
            userId: row.disconnectedByUserId,
            name: await nameOf(row.disconnectedByUserId),
          },
  };
}

// ---- Per-kind details (connected_assets.details, validated on read) ---------------------------------

const ids = z.array(z.string()).default([]);

export const adAccountDetailsSchema = z.object({
  accountStatus: z.string().default('unknown'),
  timezone: z.string().nullable().default(null),
  hasPaymentMethod: z.boolean().nullable().default(null),
  pixelExternalIds: ids,
  linkedPageExternalIds: ids,
  canRunAds: z.boolean().default(false),
  cannotRunReason: z.string().nullable().default(null),
  disableReason: z.string().nullable().default(null),
  metaReasonText: z.string().nullable().default(null),
  nextStep: z.string().nullable().default(null),
});
export const pageDetailsSchema = z.object({
  instagramAccountExternalId: z.string().nullable().default(null),
});

/** Day 16: the lead-webhook columns (a failure reason only while `failed`). */
const leadFailure = z.enum(LEAD_WEBHOOK_FAILURES).nullable().catch(null);
export const instagramDetailsSchema = z.object({
  username: z.string().nullable().default(null),
  pageExternalId: z.string().nullable().default(null),
});
export const pixelDetailsSchema = z.object({
  lastEventAt: z.string().nullable().default(null),
  adAccountExternalIds: ids,
});

const money = (amount: bigint | null, currency: string | null) =>
  amount === null || currency === null ? null : { amountMinor: Number(amount), currency };

/** One asset row as the contract's asset. The contract's strict schema checks it when sent. */
export function toAssetView(row: ConnectedAsset): ConnectedAssetView {
  const base = {
    id: row.id,
    externalId: row.externalId,
    name: row.name,
    selected: row.selected,
    usable: row.problems.length === 0,
    problems: row.problems,
    warnings: row.warnings,
  };
  const details: unknown = row.details;
  switch (row.kind) {
    case 'ad_account': {
      const d = adAccountDetailsSchema.parse(details);
      return {
        ...base,
        kind: 'ad_account',
        accountStatus: d.accountStatus,
        currency: row.currency ?? 'XXX',
        timezone: d.timezone,
        hasPaymentMethod: d.hasPaymentMethod,
        pixelExternalIds: d.pixelExternalIds,
        spendCap: money(row.spendCapMinor, row.currency),
        amountSpent: money(row.amountSpentMinor, row.currency),
        linkedPageExternalIds: d.linkedPageExternalIds,
        canRunAds: d.canRunAds,
        cannotRunReason: d.cannotRunReason,
        disableReason: d.disableReason,
        metaReasonText: d.metaReasonText,
        nextStep: d.nextStep,
        lastCheckedAt: row.checkedAt.toISOString(),
      } as ConnectedAssetView;
    }
    case 'page':
      return {
        ...base,
        kind: 'page',
        instagramAccountExternalId: pageDetailsSchema.parse(details).instagramAccountExternalId,
        leadWebhookStatus: row.leadWebhookStatus,
        leadWebhookFailure:
          row.leadWebhookStatus === 'failed' ? leadFailure.parse(row.leadWebhookFailure) : null,
      } as ConnectedAssetView;
    case 'instagram_account':
      return {
        ...base,
        kind: 'instagram_account',
        ...instagramDetailsSchema.parse(details),
      } as ConnectedAssetView;
    case 'pixel':
      return { ...base, kind: 'pixel', ...pixelDetailsSchema.parse(details) } as ConnectedAssetView;
  }
}

const KIND_ORDER = new Map<string, number>(CONNECTED_ASSET_KINDS.map((kind, i) => [kind, i]));

export function toAssetsView(
  connection: ConnectedAccount | null,
  rows: readonly ConnectedAsset[],
): ConnectedAssets {
  if (connection === null || connection.status === 'disconnected') {
    return { syncedAt: null, syncing: false, assets: [] };
  }
  const sorted = [...rows].sort(
    (a, b) =>
      (KIND_ORDER.get(a.kind) ?? 0) - (KIND_ORDER.get(b.kind) ?? 0) ||
      a.name.localeCompare(b.name) ||
      a.externalId.localeCompare(b.externalId),
  );
  return {
    syncedAt: iso(connection.assetsSyncedAt),
    syncing: connection.syncJobId !== null,
    assets: sorted.map(toAssetView),
  };
}

export function toDefaultsView(connection: ConnectedAccount | null): MetaDefaults {
  if (connection === null || connection.status === 'disconnected') {
    return { adAccountId: null, pageId: null };
  }
  return { adAccountId: connection.defaultAdAccountId, pageId: connection.defaultPageId };
}
