/**
 * What the client shared with Marketing OS, as our asset snapshot (V1 plan 3.1 steps 2 and 5; D23).
 *
 * Which assets: the token's `granular_scopes` (debug_token) list, per permission, the IDs it is
 * limited to ("If permission applies to all, targets will not be shown"). That is the assets the
 * client chose in Facebook's window:
 * - ad accounts: targets of `ads_management` or `ads_read`. Meta documents no read edge listing a
 *   portfolio's ad accounts for this token, so without targets there are none (D23 open point 1,
 *   checked with the live app);
 * - Pages: targets of `pages_show_list` (or the other Page permissions), else `GET /me/accounts`;
 * - Instagram accounts: each Page's `instagram_business_account` / `connected_instagram_account`,
 *   plus targets of `instagram_basic`;
 * - Pixels: `GET /act_{id}/adspixels` of each ad account;
 * - linked Pages of an ad account: `GET /act_{id}/promote_pages`, limited to the shared Pages.
 *
 * Errors: a token, rate-limit or outage error stops the sync (the caller marks the connection or
 * retries). A permission error on one asset keeps the asset with the `insufficient_access` problem
 * when we know enough to show it, and skips it otherwise.
 */
import type {
  AdAccountCannotRunReason,
  AdAccountStatus,
  ConnectedAssetKind,
  MetaDisableReason,
} from '@marketing-os/contracts';
import { META_PIXEL_QUIET_DAYS } from '@marketing-os/contracts';
import { checkAdAccount } from './ad-account.js';
import type { MetaClient } from './client.js';
import { MetaApiError } from './errors.js';
import {
  readAdAccount,
  readAdAccountPixels,
  readBusiness,
  readInstagramAccount,
  readMyPages,
  readPage,
  readPromotePages,
  type PageNode,
  type TokenFacts,
} from './graph.js';

interface SyncedBase {
  externalId: string;
  name: string;
  problems: string[];
  warnings: string[];
}

export type SyncedAsset =
  | (SyncedBase & {
      kind: 'ad_account';
      accountStatus: AdAccountStatus;
      currency: string;
      timezone: string | null;
      hasPaymentMethod: boolean | null;
      pixelExternalIds: string[];
      spendCapMinor: number | null;
      amountSpentMinor: number | null;
      linkedPageExternalIds: string[];
      canRunAds: boolean;
      cannotRunReason: AdAccountCannotRunReason | null;
      disableReason: MetaDisableReason | null;
      metaReasonText: string | null;
      nextStep: string | null;
    })
  | (SyncedBase & { kind: 'page'; instagramAccountExternalId: string | null })
  | (SyncedBase & {
      kind: 'instagram_account';
      username: string | null;
      pageExternalId: string | null;
    })
  | (SyncedBase & {
      kind: 'pixel';
      lastEventAt: string | null;
      adAccountExternalIds: string[];
    });

export interface AssetSnapshot {
  portfolio: { externalId: string; name: string } | null;
  assets: SyncedAsset[];
}

export interface SyncInput {
  token: string;
  facts: TokenFacts;
  /** From `/me`: the client's business portfolio. */
  clientBusinessId: string | null;
  grantedPermissions: readonly string[];
  /** The business's own currency and time zone (mismatch warnings, never blocking). */
  business: { currency: string; timezone: string };
  now: Date;
}

/** Permissions each kind needs (V1 plan 3.1): missing → `permission_missing` on those assets. */
const KIND_PERMISSIONS: Readonly<Record<ConnectedAssetKind, readonly string[]>> = {
  ad_account: ['ads_management', 'ads_read'],
  page: ['pages_show_list', 'pages_read_engagement'],
  instagram_account: ['instagram_basic'],
  pixel: ['ads_management'],
};

const PAGE_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_ads',
  'pages_manage_metadata',
  'leads_retrieval',
];

const STATUS_PROBLEM: Partial<Record<AdAccountStatus, string>> = {
  disabled: 'account_disabled',
  payment_issue: 'account_payment_issue',
  under_review: 'account_under_review',
  closing: 'account_closed',
  closed: 'account_closed',
};

function isAssetLevel(error: unknown): boolean {
  return (
    error instanceof MetaApiError &&
    (error.kind === 'permission_missing' || error.kind === 'unknown')
  );
}

/** Meta's IDs are digits; anything else is dropped (contracts `metaExternalIdSchema`). */
function cleanIds(ids: Iterable<string>): string[] {
  return [...new Set([...ids].filter((id) => /^\d{1,32}$/.test(id)))];
}

function targetsOf(facts: TokenFacts, scopes: readonly string[]): string[] | null {
  let found = false;
  const ids: string[] = [];
  for (const scope of scopes) {
    const t = facts.targets.get(scope);
    if (t !== undefined) {
      found = true;
      ids.push(...t);
    }
  }
  return found ? cleanIds(ids) : null;
}

export async function syncAssets(client: MetaClient, input: SyncInput): Promise<AssetSnapshot> {
  const { token, facts } = input;
  const granted = new Set(input.grantedPermissions);
  const missingFor = (kind: ConnectedAssetKind) =>
    KIND_PERMISSIONS[kind].every((permission) => !granted.has(permission));

  // Portfolio.
  const portfolioId =
    input.clientBusinessId ?? targetsOf(facts, ['business_management'])?.[0] ?? null;
  let portfolio: AssetSnapshot['portfolio'] = null;
  if (portfolioId !== null) {
    try {
      portfolio = {
        externalId: portfolioId,
        name: (await readBusiness(client, token, portfolioId)).name,
      };
    } catch (error) {
      if (!isAssetLevel(error)) throw error;
      portfolio = { externalId: portfolioId, name: portfolioId };
    }
  }

  // Pages and their Instagram accounts.
  const pageTargets = targetsOf(facts, PAGE_SCOPES);
  let pageNodes: PageNode[] = [];
  if (pageTargets === null) {
    if (granted.has('pages_show_list')) pageNodes = await readMyPages(client, token);
  } else {
    for (const pageId of pageTargets) {
      try {
        pageNodes.push(await readPage(client, token, pageId));
      } catch (error) {
        if (!isAssetLevel(error)) throw error;
      }
    }
  }
  const pages: SyncedAsset[] = [];
  const igToPage = new Map<string, string>();
  for (const node of pageNodes) {
    const ig = node.instagram_business_account?.id ?? node.connected_instagram_account?.id ?? null;
    if (ig !== null) igToPage.set(ig, node.id);
    pages.push({
      kind: 'page',
      externalId: node.id,
      name: node.name ?? node.id,
      problems: missingFor('page') ? ['permission_missing'] : [],
      warnings: [],
      instagramAccountExternalId: ig,
    });
  }
  const sharedPageIds = new Set(pages.map((page) => page.externalId));

  const igIds = cleanIds([...igToPage.keys(), ...(targetsOf(facts, ['instagram_basic']) ?? [])]);
  const instagram: SyncedAsset[] = [];
  for (const igId of igIds) {
    let username: string | null = null;
    let name: string | null = null;
    if (granted.has('instagram_basic')) {
      try {
        ({ username, name } = await readInstagramAccount(client, token, igId));
      } catch (error) {
        if (!isAssetLevel(error)) throw error;
      }
    }
    instagram.push({
      kind: 'instagram_account',
      externalId: igId,
      name: name ?? (username === null ? igId : `@${username}`),
      problems: missingFor('instagram_account') ? ['permission_missing'] : [],
      warnings: [],
      username,
      pageExternalId: igToPage.get(igId) ?? null,
    });
  }

  // Ad accounts, their Pixels and linked Pages.
  const adAccountIds = targetsOf(facts, ['ads_management', 'ads_read']) ?? [];
  const adAccounts: SyncedAsset[] = [];
  const pixels = new Map<string, Extract<SyncedAsset, { kind: 'pixel' }>>();
  const quietBefore = input.now.getTime() - META_PIXEL_QUIET_DAYS * 24 * 60 * 60 * 1000;
  for (const id of adAccountIds) {
    let node;
    try {
      node = await readAdAccount(client, token, id);
    } catch (error) {
      if (!isAssetLevel(error)) throw error;
      continue;
    }
    const check = checkAdAccount(node);
    const problems: string[] = [];
    const statusProblem = STATUS_PROBLEM[check.accountStatus];
    if (statusProblem !== undefined) problems.push(statusProblem);
    if (missingFor('ad_account')) problems.push('permission_missing');

    const warnings: string[] = [];
    if (check.hasPaymentMethod === false) warnings.push('no_payment_method');
    if (check.hasPaymentMethod === null) warnings.push('payment_method_unknown');
    if (check.currency !== input.business.currency) warnings.push('currency_mismatch');
    if (check.timezone !== null && check.timezone !== input.business.timezone) {
      warnings.push('timezone_mismatch');
    }

    let pixelIds: string[] = [];
    try {
      for (const pixel of await readAdAccountPixels(client, token, node.account_id)) {
        pixelIds.push(pixel.id);
        const existing = pixels.get(pixel.id);
        if (existing) {
          existing.adAccountExternalIds.push(node.account_id);
          continue;
        }
        const fired = pixel.last_fired_time === undefined ? NaN : Date.parse(pixel.last_fired_time);
        const lastEventAt = Number.isNaN(fired) ? null : new Date(fired).toISOString();
        pixels.set(pixel.id, {
          kind: 'pixel',
          externalId: pixel.id,
          name: pixel.name ?? pixel.id,
          problems: pixel.is_unavailable === true ? ['insufficient_access'] : [],
          warnings:
            lastEventAt === null || fired < quietBefore ? ['pixel_not_receiving_events'] : [],
          lastEventAt,
          adAccountExternalIds: [node.account_id],
        });
      }
    } catch (error) {
      if (!isAssetLevel(error)) throw error;
    }
    pixelIds = cleanIds(pixelIds);

    let linked: string[] = [];
    try {
      linked = (await readPromotePages(client, token, node.account_id)).filter((pageId) =>
        sharedPageIds.has(pageId),
      );
    } catch (error) {
      if (!isAssetLevel(error)) throw error;
    }

    adAccounts.push({
      kind: 'ad_account',
      externalId: node.account_id,
      name: node.name ?? node.account_id,
      problems,
      warnings,
      accountStatus: check.accountStatus,
      currency: check.currency,
      timezone: check.timezone,
      hasPaymentMethod: check.hasPaymentMethod,
      pixelExternalIds: pixelIds,
      spendCapMinor: check.spendCapMinor,
      amountSpentMinor: check.amountSpentMinor,
      linkedPageExternalIds: cleanIds(linked),
      canRunAds: check.canRunAds,
      cannotRunReason: check.cannotRunReason,
      disableReason: check.disableReason,
      metaReasonText: check.metaReasonText,
      nextStep: check.nextStep,
    });
  }

  return {
    portfolio,
    assets: [...adAccounts, ...pages, ...instagram, ...pixels.values()].filter((asset) =>
      /^\d{1,32}$/.test(asset.externalId),
    ),
  };
}
