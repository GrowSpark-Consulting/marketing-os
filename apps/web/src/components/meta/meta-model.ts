/**
 * View model for Connect with Facebook and the Meta asset picker (Week 2, day 13).
 *
 * There is no Meta contract on `main` yet (apps/web/docs/contract-requests/meta-connect-and-assets.md).
 * These are UI types, not API shapes: one adapter will map Developer A's contract to them. Names
 * follow the Week 2 Backend Plan (day 13) and the vault's token statuses, and are pending
 * confirmation. Nothing here holds or shows a token, an authorization code or a state value.
 */

/**
 * Where the business's Meta connection stands.
 * - `not_connected`: never connected, or the record is gone.
 * - `active`: connected and working.
 * - `expiring`: works, but Facebook access ends soon; a reconnect is due.
 * - `needs_reconnect`: saved without every permission, or Facebook no longer accepts it.
 * - `revoked`: disconnected in Marketing OS (or removed on Facebook).
 */
export type MetaConnectionStatus =
  'not_connected' | 'active' | 'expiring' | 'needs_reconnect' | 'revoked';

/** Why a connection needs a reconnect, when the server says. */
export type MetaReconnectReason = 'missing_permissions' | 'token_invalid';

export type MetaConnection = {
  status: MetaConnectionStatus;
  /** The Facebook account's display name, as Meta returns it. */
  accountName: string | null;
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
  /** When it was disconnected (status revoked). */
  revokedAt: string | null;
};

export const NOT_CONNECTED: MetaConnection = {
  status: 'not_connected',
  accountName: null,
  connectedByName: null,
  connectedAt: null,
  expiresAt: null,
  lastCheckedAt: null,
  reconnectReason: null,
  missingPermissions: [],
  revokedAt: null,
};

/**
 * The permissions Marketing OS asks for (V1 plan 3.1, step 3), with what each one lets us do, in
 * plain words. The list in the contract wins once it exists.
 */
export const META_PERMISSION_LABELS: Readonly<Record<string, string>> = {
  ads_management: 'Create and manage your ads',
  ads_read: 'Read your ad results',
  business_management: 'See your business portfolio',
  pages_show_list: 'See your Facebook Pages',
  pages_read_engagement: 'Read posts and engagement on your Pages',
  pages_manage_ads: 'Run ads for your Pages',
  pages_manage_metadata: 'Receive updates from your Pages, such as new leads',
  leads_retrieval: 'Collect leads from your lead forms',
};

/** A plain label for a Meta permission; an unknown name is shown as it is. */
export function permissionLabel(name: string): string {
  return META_PERMISSION_LABELS[name] ?? name;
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
    case 'revoked':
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

/** Kinds the plan names (day 13, step 4). Which of them the picker offers is a prop. */
export type MetaAssetKind = 'business' | 'ad_account' | 'page' | 'instagram' | 'pixel';

export type MetaAssetKindOption = {
  kind: MetaAssetKind;
  /** Plural label, e.g. "Facebook Pages". */
  label: string;
  /** Singular label, e.g. "Facebook Page". */
  singular: string;
  /** More than one can be chosen; otherwise choosing one replaces the other. */
  multiple: boolean;
};

export type MetaAsset = {
  /** Meta's ID for the asset (for example act_123 for an ad account). Not a secret. */
  id: string;
  kind: MetaAssetKind;
  name: string;
  /** One line from the server, e.g. "INR · Active" for an ad account. */
  detail: string | null;
  /** Why it cannot be chosen (for example the ad account is disabled), from the server. */
  unavailableReason: string | null;
};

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
        asset.id.toLowerCase().includes(query)),
  );
}

/**
 * The selection after toggling `asset`. For a kind that allows one, choosing an asset replaces the
 * other of that kind. Assets that cannot be chosen are never added.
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
  const multiple = kinds.find((option) => option.kind === asset.kind)?.multiple ?? true;
  if (!multiple) {
    for (const other of assets) if (other.kind === asset.kind) next.delete(other.id);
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
  | { kind: 'invalid' };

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
