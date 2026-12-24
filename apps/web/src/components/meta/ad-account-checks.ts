import {
  META_PIXEL_QUIET_DAYS,
  type ConnectedAsset,
  type ConnectedAssets,
} from '@marketing-os/contracts';

/**
 * Day 15 (DEV-B plan, Week 3): the health checks of the business's chosen ad account, from the
 * connected assets (D23, `shared/connections.ts`): status, currency, time zone, payment method,
 * Pixel and Page (V1 plan 3.1 step 5). Every check is worked out from contract fields only; nothing
 * here calls Meta. A `fail` means ads cannot run; a `warning` means they can, with something to
 * know; `unknown` means Meta did not tell us.
 */

export type CheckTone = 'pass' | 'warning' | 'fail' | 'unknown';

export type CheckId = 'status' | 'currency' | 'timezone' | 'payment' | 'pixel' | 'page';

export type AdAccountCheck = {
  id: CheckId;
  label: string;
  tone: CheckTone;
  /** One plain sentence: what we found, and what to do when it is not a pass. */
  detail: string;
};

export type AdAccountHealth =
  | { status: 'no_account' }
  | {
      status: 'checked';
      accountName: string;
      accountExternalId: string;
      /** False when any check fails. */
      canRunAds: boolean;
      /** The failing checks' details, in check order: why ads cannot run. */
      reasons: string[];
      checks: AdAccountCheck[];
    };

type AdAccount = Extract<ConnectedAsset, { kind: 'ad_account' }>;
type Pixel = Extract<ConnectedAsset, { kind: 'pixel' }>;
type Page = Extract<ConnectedAsset, { kind: 'page' }>;

export const CHECK_LABELS: Readonly<Record<CheckId, string>> = {
  status: 'Account status',
  currency: 'Currency',
  timezone: 'Time zone',
  payment: 'Payment method',
  pixel: 'Pixel',
  page: 'Facebook Page',
};

const STATUS_DETAILS: Readonly<Record<AdAccount['accountStatus'], string>> = {
  active: 'Active on Facebook.',
  disabled: 'Facebook has disabled this ad account. Ads cannot run until Facebook enables it.',
  payment_issue:
    'Facebook reports an unpaid balance on this ad account. Settle it in Ads Manager before ads can run.',
  under_review: 'Facebook is reviewing this ad account. Ads cannot run until the review ends.',
  closing: 'This ad account is being closed on Facebook.',
  closed: 'This ad account is closed on Facebook.',
  unknown: 'Facebook reported a status we do not recognise. Refresh, or check it in Ads Manager.',
};

/** Pixels count as recent when Meta saw an event in the last 7 days (`META_PIXEL_QUIET_DAYS`). */
export const PIXEL_RECENT_DAYS = META_PIXEL_QUIET_DAYS;

function statusCheck(account: AdAccount): AdAccountCheck {
  if (account.canRunAds === false && account.metaReasonText) {
    return {
      id: 'status',
      label: CHECK_LABELS.status,
      tone: 'fail',
      detail: account.nextStep
        ? `${account.metaReasonText} ${account.nextStep}`
        : account.metaReasonText,
    };
  }
  // Active on Facebook, but Marketing OS lacks access to it (D23 `problems`).
  if (account.accountStatus === 'active' && !account.usable) {
    return {
      id: 'status',
      label: CHECK_LABELS.status,
      tone: 'fail',
      detail: account.problems.includes('permission_missing')
        ? 'A Facebook permission Marketing OS needs was not granted. Reconnect Facebook to grant it.'
        : 'Marketing OS was not given enough access to this ad account. Give it full control in Business Settings on Facebook.',
    };
  }
  return {
    id: 'status',
    label: CHECK_LABELS.status,
    tone:
      account.accountStatus === 'active'
        ? 'pass'
        : account.accountStatus === 'unknown'
          ? 'unknown'
          : 'fail',
    detail: STATUS_DETAILS[account.accountStatus],
  };
}

function currencyCheck(account: AdAccount, businessCurrency: string): AdAccountCheck {
  const same = !account.warnings.includes('currency_mismatch') && account.currency === businessCurrency;
  return {
    id: 'currency',
    label: CHECK_LABELS.currency,
    tone: same ? 'pass' : 'warning',
    detail: same
      ? `${account.currency}, the same as your business.`
      : `Facebook bills this account in ${account.currency}, but your business uses ${businessCurrency}. Budgets and spend are shown in ${account.currency}.`,
  };
}

function timezoneCheck(account: AdAccount, businessTimezone: string): AdAccountCheck {
  if (account.timezone === null) {
    return {
      id: 'timezone',
      label: CHECK_LABELS.timezone,
      tone: 'unknown',
      detail: 'Facebook did not share this account’s time zone.',
    };
  }
  const same =
    !account.warnings.includes('timezone_mismatch') && account.timezone === businessTimezone;
  return {
    id: 'timezone',
    label: CHECK_LABELS.timezone,
    tone: same ? 'pass' : 'warning',
    detail: same
      ? `${account.timezone}, the same as your business.`
      : `This account runs on ${account.timezone}, your business on ${businessTimezone}. Daily budgets and results reset at midnight ${account.timezone}.`,
  };
}

function paymentCheck(account: AdAccount): AdAccountCheck {
  if (account.hasPaymentMethod === null) {
    return {
      id: 'payment',
      label: CHECK_LABELS.payment,
      tone: 'unknown',
      detail:
        'We could not see the payment method. Marketing OS needs full control of the ad account to check it.',
    };
  }
  return {
    id: 'payment',
    label: CHECK_LABELS.payment,
    tone: account.hasPaymentMethod ? 'pass' : 'fail',
    detail: account.hasPaymentMethod
      ? 'A payment method is set up on Facebook.'
      : 'No payment method on Facebook. Add one in Ads Manager before ads can be published.',
  };
}

function pixelCheck(account: AdAccount, pixels: readonly Pixel[], now: number): AdAccountCheck {
  const chosen = pixels.find(
    (pixel) =>
      pixel.selected && account.pixelExternalIds.includes(pixel.externalId) && pixel.usable,
  );
  if (!chosen) {
    return {
      id: 'pixel',
      label: CHECK_LABELS.pixel,
      tone: 'warning',
      detail:
        account.pixelExternalIds.length === 0
          ? 'No Pixel is shared with this ad account. Lead ads still run; website results are not tracked.'
          : 'Choose one of this ad account’s Pixels to track website results. Lead ads still run without one.',
    };
  }
  const recent =
    chosen.lastEventAt !== null &&
    now - Date.parse(chosen.lastEventAt) <= PIXEL_RECENT_DAYS * 24 * 60 * 60 * 1000;
  return {
    id: 'pixel',
    label: CHECK_LABELS.pixel,
    tone: recent && !chosen.warnings.includes('pixel_not_receiving_events') ? 'pass' : 'warning',
    detail: recent
      ? `${chosen.name} is receiving events.`
      : `${chosen.name} has not received events in the last ${String(PIXEL_RECENT_DAYS)} days. Check that it is installed on your website.`,
  };
}

function pageCheck(account: AdAccount, pages: readonly Page[]): AdAccountCheck {
  const chosen = pages.filter((page) => page.selected && page.usable);
  const linkedIds = account.linkedPageExternalIds;
  const eligible =
    linkedIds !== undefined
      ? chosen.filter((page) => linkedIds.includes(page.externalId))
      : chosen;
  return {
    id: 'page',
    label: CHECK_LABELS.page,
    tone: eligible.length > 0 ? 'pass' : 'fail',
    detail:
      chosen.length === 0
        ? 'Choose a Facebook Page. Every ad runs from a Page.'
        : eligible.length === 0
          ? 'Choose a Facebook Page that is linked to this ad account. Every ad runs from a Page.'
          : eligible.length === 1
            ? `Ads run from ${eligible[0]?.name ?? 'your Page'}.`
            : `${String(eligible.length)} Pages chosen; you pick one for each campaign.`,
  };
}

/**
 * The checks for the chosen ad account (one per business, D23). `now` is passed in so the Pixel's
 * "recent" window is testable.
 */
export function adAccountHealth(
  assets: ConnectedAssets,
  business: { currency: string; timezone: string },
  now: number = Date.now(),
): AdAccountHealth {
  const account = assets.assets.find(
    (asset): asset is AdAccount => asset.kind === 'ad_account' && asset.selected,
  );
  if (!account) return { status: 'no_account' };
  const pixels = assets.assets.filter((asset): asset is Pixel => asset.kind === 'pixel');
  const pages = assets.assets.filter((asset): asset is Page => asset.kind === 'page');

  const checks = [
    statusCheck(account),
    currencyCheck(account, business.currency),
    timezoneCheck(account, business.timezone),
    paymentCheck(account),
    pixelCheck(account, pixels, now),
    pageCheck(account, pages),
  ];
  const reasons = checks.filter((check) => check.tone === 'fail').map((check) => check.detail);
  return {
    status: 'checked',
    accountName: account.name,
    accountExternalId: account.externalId,
    canRunAds: reasons.length === 0,
    reasons,
    checks,
  };
}
