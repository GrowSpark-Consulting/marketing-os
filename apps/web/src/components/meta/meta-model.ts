/**
 * View model and adapter helpers for Connect with Facebook and the Meta asset picker (Week 2, day 13; D23).
 * Types and constants align with `@marketing-os/contracts` (`shared/connections.ts`).
 */
import {
  CONNECTED_ASSET_KINDS,
  META_ASSET_SELECTION_LIMITS,
  type ConnectedAsset,
  type ConnectedAssetKind,
  type ConnectionStatus,
  type MetaConnection as ContractMetaConnection,
  type MetaPermission,
  type ReconnectReason,
} from '@marketing-os/contracts';

export type MetaConnectionStatus = ConnectionStatus;
export type MetaReconnectReason = ReconnectReason;
export type MetaAssetKind = ConnectedAssetKind;

export type MetaConnection = {
  status: MetaConnectionStatus;
  /** The Meta business portfolio name (D23; no personal Facebook name is stored). */
  portfolioName: string | null;
  /** The Marketing OS member who connected it. */
  connectedByName: string | null;
  connectedAt: string | null;
  /** When Facebook access ends, if Meta gives an end date. */
  expiresAt: string | null;
  /** When the daily token check last ran. */
  lastCheckedAt: string | null;
  reconnectReason: MetaReconnectReason | null;
  /** Meta permission names that were not granted (empty unless missing_permissions). */
  missingPermissions: readonly string[];
  /** When it was disconnected (status disconnected). */
  disconnectedAt: string | null;
  /** Who disconnected it (member or system). */
  disconnectedByName: string | null;
};

export const NOT_CONNECTED: MetaConnection = {
  status: 'not_connected',
  portfolioName: null,
  connectedByName: null,
  connectedAt: null,
  expiresAt: null,
  lastCheckedAt: null,
  reconnectReason: null,
  missingPermissions: [],
  disconnectedAt: null,
  disconnectedByName: null,
};

export function toMetaConnectionView(connection: ContractMetaConnection): MetaConnection {
  return {
    status: connection.status,
    portfolioName: connection.portfolio?.name ?? null,
    connectedByName: connection.connectedBy?.name ?? null,
    connectedAt: connection.connectedAt,
    expiresAt: connection.accessExpiresAt,
    lastCheckedAt: connection.lastCheckedAt,
    reconnectReason: connection.reconnectReason,
    missingPermissions: connection.missingPermissions,
    disconnectedAt: connection.disconnectedAt,
    disconnectedByName: connection.disconnectedBy?.name ?? null,
  };
}

/** Plain-word labels for each permission in `META_PERMISSIONS`. */
export const META_PERMISSION_LABELS: Readonly<Record<MetaPermission, string>> = {
  ads_management: 'Create and manage your ads',
  ads_read: 'Read your ad results',
  business_management: 'See your business portfolio',
  pages_show_list: 'See your Facebook Pages',
  pages_read_engagement: 'Read posts and engagement on your Pages',
  pages_manage_ads: 'Run ads for your Pages',
  pages_manage_metadata: 'Receive updates from your Pages, such as new leads',
  leads_retrieval: 'Collect leads from your lead forms',
  instagram_basic: 'Read your linked Instagram accounts',
};

/** A plain label for a Meta permission; an unknown name is shown as it is. */
export function permissionLabel(name: string): string {
  return (META_PERMISSION_LABELS as Readonly<Record<string, string>>)[name] ?? name;
}

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger';

/** Badge text and tone for each status. */
export function statusBadge(status: MetaConnectionStatus): { label: string; tone: StatusTone } {
  switch (status) {
    case 'active':
      return { label: 'Connected', tone: 'success' };
    case 'expiring':
      return { label: 'Reconnect soon', tone: 'warning' };
    case 'needs_reconnect':
      return { label: 'Needs reconnect', tone: 'danger' };
    case 'disconnected':
      return { label: 'Disconnected', tone: 'neutral' };
    case 'not_connected':
      return { label: 'Not connected', tone: 'neutral' };
  }
}

/** Whether the connection can be used right now (an expiring one still works). */
export function isUsable(status: MetaConnectionStatus): boolean {
  return status === 'active' || status === 'expiring';
}

// ---- Assets ----------------------------------------------------------------------------------------

export type MetaAssetKindOption = {
  kind: MetaAssetKind;
  /** Plural label, e.g. "Facebook Pages". */
  label: string;
  /** Singular label, e.g. "Facebook Page". */
  singular: string;
  /** More than one can be chosen; otherwise choosing one replaces the other. */
  multiple: boolean;
  /** Maximum selectable assets of this kind (`META_ASSET_SELECTION_LIMITS`). */
  maxSelected?: number | undefined;
};

const KIND_LABELS: Readonly<Record<ConnectedAssetKind, { label: string; singular: string }>> = {
  ad_account: { label: 'Ad accounts', singular: 'Ad account' },
  page: { label: 'Facebook Pages', singular: 'Facebook Page' },
  instagram_account: { label: 'Instagram accounts', singular: 'Instagram account' },
  pixel: { label: 'Pixels', singular: 'Pixel' },
};

export const DEFAULT_META_ASSET_KINDS: readonly MetaAssetKindOption[] = CONNECTED_ASSET_KINDS.map(
  (kind) => ({
    kind,
    label: KIND_LABELS[kind].label,
    singular: KIND_LABELS[kind].singular,
    multiple: META_ASSET_SELECTION_LIMITS[kind] > 1,
    maxSelected: META_ASSET_SELECTION_LIMITS[kind],
  }),
);

export type MetaAsset = {
  /** Our ID (`id` from `connectedAssetsSchema`). */
  id: string;
  /** Meta's external ID (for display/search). */
  externalId?: string | undefined;
  kind: MetaAssetKind;
  name: string;
  /** One line built from contract fields, e.g. "INR · Active" for an ad account. */
  detail: string | null;
  /** Why it cannot be chosen (`usable: false`), from `problems`. */
  unavailableReason: string | null;
  /** Non-blocking warnings (e.g. `no_payment_method`), still selectable. */
  warning?: string | null | undefined;
};

const PROBLEM_LABELS: Record<ConnectedAsset['problems'][number], string> = {
  account_disabled: 'This ad account is disabled on Facebook.',
  account_payment_issue: 'This ad account has a payment issue on Facebook.',
  account_under_review: 'This ad account is under review by Facebook.',
  account_closed: 'This ad account is closed.',
  insufficient_access: 'Marketing OS was not given enough access to this asset.',
  permission_missing: 'A required Facebook permission was not granted.',
};

const WARNING_LABELS: Record<ConnectedAsset['warnings'][number], string> = {
  no_payment_method: 'No payment method on Facebook. Add one before publishing ads.',
  payment_method_unknown: 'Could not check payment method on Facebook.',
  pixel_not_receiving_events: 'This Pixel has not received recent events.',
  currency_mismatch: 'This account’s currency is not your business’s.',
  timezone_mismatch: 'This account’s time zone is not your business’s.',
};

export function toMetaAssetView(asset: ConnectedAsset): MetaAsset {
  // Every problem and warning, not only the first (Day 15): each is a separate thing to fix.
  const unavailableReason =
    asset.usable || asset.problems.length === 0
      ? null
      : asset.problems.map((problem) => PROBLEM_LABELS[problem]).join(' ');
  const warnings = asset.warnings.map((code) => WARNING_LABELS[code]);
  const warning = warnings.length > 0 ? warnings.join(' ') : null;

  let detail: string | null = null;
  if (asset.kind === 'ad_account') {
    detail = `${asset.currency} · ${asset.accountStatus.replace(/_/g, ' ')}`;
  } else if (asset.kind === 'instagram_account' && asset.username) {
    detail = `@${asset.username}`;
  } else if (asset.kind === 'pixel') {
    // The sync decides what "recent" means (`pixel_not_receiving_events`), not the browser.
    detail =
      asset.lastEventAt !== null && !asset.warnings.includes('pixel_not_receiving_events')
        ? 'Receiving events'
        : 'No recent events';
  }

  return {
    id: asset.id,
    externalId: asset.externalId,
    kind: asset.kind,
    name: asset.name,
    detail,
    unavailableReason,
    warning,
  };
}

export type AssetFilter = { kind: MetaAssetKind | 'all'; query: string };

export const ALL_ASSETS: AssetFilter = { kind: 'all', query: '' };

/** Assets matching the kind and a case-insensitive search on name or ID. */
export function filterAssets(
  assets: readonly MetaAsset[],
  filter: AssetFilter,
): readonly MetaAsset[] {
  const query = filter.query.trim().toLowerCase();
  return assets.filter(
    (asset) =>
      (filter.kind === 'all' || asset.kind === filter.kind) &&
      (query === '' ||
        asset.name.toLowerCase().includes(query) ||
        asset.id.toLowerCase().includes(query) ||
        (asset.externalId?.toLowerCase().includes(query) ?? false)),
  );
}

/**
 * The selection after toggling `asset`. For a kind that allows one, choosing an asset replaces the
 * other of that kind. Respects `maxSelected` (or `META_ASSET_SELECTION_LIMITS`). Assets that cannot
 * be chosen are never added.
 */
export function toggleAsset(
  selected: ReadonlySet<string>,
  asset: MetaAsset,
  assets: readonly MetaAsset[],
  kinds: readonly MetaAssetKindOption[],
): ReadonlySet<string> {
  const next = new Set(selected);
  if (next.has(asset.id)) {
    next.delete(asset.id);
    return next;
  }
  if (asset.unavailableReason !== null) return selected;
  const option = kinds.find((item) => item.kind === asset.kind);
  const multiple = option?.multiple ?? true;
  if (!multiple) {
    for (const other of assets) if (other.kind === asset.kind) next.delete(other.id);
  } else {
    const maxSelected = option?.maxSelected ?? META_ASSET_SELECTION_LIMITS[asset.kind];
    const currentCount = assets.filter(
      (other) => other.kind === asset.kind && next.has(other.id),
    ).length;
    if (currentCount >= maxSelected) return selected;
  }
  next.add(asset.id);
  return next;
}

/** The selection without any asset of `kind` ("No ad account"). */
export function clearKind(
  selected: ReadonlySet<string>,
  kind: MetaAssetKind,
  assets: readonly MetaAsset[],
): ReadonlySet<string> {
  const next = new Set(selected);
  for (const asset of assets) if (asset.kind === kind) next.delete(asset.id);
  return next;
}

export type SelectionChange = {
  added: readonly MetaAsset[];
  removed: readonly MetaAsset[];
  kept: readonly MetaAsset[];
};

/** What saving `selected` would change compared with the saved IDs. */
export function selectionChange(
  assets: readonly MetaAsset[],
  saved: ReadonlySet<string>,
  selected: ReadonlySet<string>,
): SelectionChange {
  return {
    added: assets.filter((asset) => selected.has(asset.id) && !saved.has(asset.id)),
    removed: assets.filter((asset) => saved.has(asset.id) && !selected.has(asset.id)),
    kept: assets.filter((asset) => saved.has(asset.id) && selected.has(asset.id)),
  };
}

/** "2 Facebook Pages, 1 ad account" style summary, in the order of `kinds`. */
export function selectionSummary(
  chosen: readonly MetaAsset[],
  kinds: readonly MetaAssetKindOption[],
  locale: string,
): string {
  const number = new Intl.NumberFormat(locale);
  const parts = kinds.flatMap((option) => {
    const count = chosen.filter((asset) => asset.kind === option.kind).length;
    if (count === 0) return [];
    return [`${number.format(count)} ${count === 1 ? option.singular : option.label}`];
  });
  return parts.length === 0 ? 'Nothing selected' : parts.join(', ');
}

// ---- Callback --------------------------------------------------------------------------------------

/**
 * What Facebook sends back to our callback page. Only `code` and `state` go on to the API; they
 * are never logged, stored or shown.
 */
export type MetaCallbackParams =
  | { kind: 'complete'; code: string; state: string }
  | { kind: 'cancelled' }
  /** Facebook's own error text is not kept: anyone can put text in a link. */
  | { kind: 'denied' }
  | { kind: 'invalid' }
  | { kind: 'missing_business' };

/** Reads Facebook's redirect query (`code` + `state`, or `error` and `error_reason`). */
export function readMetaCallback(search: string): MetaCallbackParams {
  const params = new URLSearchParams(search);
  const error = params.get('error');
  if (error !== null) {
    if (params.get('error_reason') === 'user_denied') return { kind: 'cancelled' };
    return { kind: 'denied' };
  }
  const code = params.get('code');
  const state = params.get('state');
  if (code === null || code === '' || state === null || state === '') return { kind: 'invalid' };
  return { kind: 'complete', code, state };
}
