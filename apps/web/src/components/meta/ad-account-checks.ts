import type { ConnectedAsset, ConnectedAssets } from '@marketing-os/contracts';
import { formatMoney } from '@/lib/format';

/**
 * Day 15 (DEV-B plan, Week 3): the health checks of the business's chosen ad account, from the
 * connected assets (D23, `shared/connections.ts`): status, currency, time zone, payment method,
 * spending limit, Pixel and Page (V1 plan 3.1 step 5).
 *
 * The API decides: `canRunAds` with `cannotRunReason`, `metaReasonText` and `nextStep`, and the
 * `warnings` for currency, time zone and Pixel. This file only puts each answer on its row. The one
 * rule for the screen is the Page (contract answer 2): a selected, usable Page must be one this ad
 * account can promote. A `fail` means ads cannot run; a `warning` means they can, with something to
 * know; `unknown` means Meta did not tell us.
 */

export type CheckTone = 'pass' | 'warning' | 'fail' | 'unknown';

export type CheckId =
  'status' | 'currency' | 'timezone' | 'payment' | 'spending' | 'pixel' | 'page';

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
      /** When Meta was last asked about this account; null when unknown. */
      lastCheckedAt: string | null;
      /** False when the API says so, or when any check fails. */
      canRunAds: boolean;
      /** The failing checks' details, in check order: why ads cannot run. */
      reasons: string[];
      checks: AdAccountCheck[];
    };

type AdAccount = Extract<ConnectedAsset, { kind: 'ad_account' }>;
type Pixel = Extract<ConnectedAsset, { kind: 'pixel' }>;
type Page = Extract<ConnectedAsset, { kind: 'page' }>;
type Business = { currency: string; timezone: string; locale: string };

export const CHECK_LABELS: Readonly<Record<CheckId, string>> = {
  status: 'Account status',
  currency: 'Currency',
  timezone: 'Time zone',
  payment: 'Payment method',
  spending: 'Spending limit',
  pixel: 'Pixel',
  page: 'Facebook Page',
};

const check = (id: CheckId, tone: CheckTone, detail: string): AdAccountCheck => ({
  id,
  label: CHECK_LABELS[id],
  tone,
  detail,
});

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

/** The row that shows the API's reason; everything else is about the account itself. */
function reasonRow(account: AdAccount): CheckId | null {
  if (account.canRunAds !== false) return null;
  if (account.cannotRunReason === 'no_payment_method') return 'payment';
  if (account.cannotRunReason === 'spend_cap_reached') return 'spending';
  return 'status';
}

/** The API's own words for why ads cannot run, and what to do next. */
function reasonText(account: AdAccount, fallback: string): string {
  return [account.metaReasonText ?? fallback, account.nextStep].filter(Boolean).join(' ');
}

function statusCheck(account: AdAccount): AdAccountCheck {
  if (reasonRow(account) === 'status') {
    return check(
      'status',
      'fail',
      reasonText(
        account,
        account.accountStatus === 'active'
          ? 'Facebook does not let this ad account run ads.'
          : STATUS_DETAILS[account.accountStatus],
      ),
    );
  }
  // Active on Facebook, but Marketing OS lacks access to it (D23 `problems`).
  if (account.accountStatus === 'active' && !account.usable) {
    return check(
      'status',
      'fail',
      account.problems.includes('permission_missing')
        ? 'A Facebook permission Marketing OS needs was not granted. Reconnect Facebook to grant it.'
        : 'Marketing OS was not given enough access to this ad account. Give it full control in Business Settings on Facebook.',
    );
  }
  const tone =
    account.accountStatus === 'active'
      ? 'pass'
      : account.accountStatus === 'unknown'
        ? 'unknown'
        : 'fail';
  return check('status', tone, STATUS_DETAILS[account.accountStatus]);
}

function currencyCheck(account: AdAccount, business: Business): AdAccountCheck {
  return account.warnings.includes('currency_mismatch')
    ? check(
        'currency',
        'warning',
        `Facebook bills this account in ${account.currency}, but your business uses ${business.currency}. Budgets and spend are shown in ${account.currency}.`,
      )
    : check('currency', 'pass', `${account.currency}, the same as your business.`);
}

function timezoneCheck(account: AdAccount, business: Business): AdAccountCheck {
  if (account.timezone === null) {
    return check('timezone', 'unknown', 'Facebook did not share this account’s time zone.');
  }
  return account.warnings.includes('timezone_mismatch')
    ? check(
        'timezone',
        'warning',
        `This account runs on ${account.timezone}, your business on ${business.timezone}. Daily budgets and results reset at midnight ${account.timezone}.`,
      )
    : check('timezone', 'pass', `${account.timezone}, the same as your business.`);
}

function paymentCheck(account: AdAccount): AdAccountCheck {
  const none = 'No payment method on Facebook. Add one in Ads Manager before ads can be published.';
  if (reasonRow(account) === 'payment') return check('payment', 'fail', reasonText(account, none));
  if (account.hasPaymentMethod === null) {
    return check(
      'payment',
      'unknown',
      'We could not see the payment method. Marketing OS needs full control of the ad account to check it.',
    );
  }
  return account.hasPaymentMethod
    ? check('payment', 'pass', 'A payment method is set up on Facebook.')
    : check('payment', 'fail', none);
}

/** Null when the API did not send the spending fields (optional in the contract for now). */
function spendingCheck(account: AdAccount, business: Business): AdAccountCheck | null {
  const { spendCap, amountSpent } = account;
  if (spendCap === undefined && amountSpent === undefined && reasonRow(account) !== 'spending') {
    return null;
  }
  const cap = spendCap ? formatMoney(spendCap, business.locale) : null;
  const spent = amountSpent ? formatMoney(amountSpent, business.locale) : null;
  const facts =
    cap === null
      ? `No spending limit on Facebook.${spent === null ? '' : ` ${spent} spent so far.`}`
      : spent === null
        ? `Facebook stops ads at ${cap}. We could not see how much is spent.`
        : `${spent} spent of the ${cap} limit on Facebook.`;
  if (reasonRow(account) === 'spending') {
    const reason = reasonText(account, 'This ad account has reached its spending limit.');
    return check('spending', 'fail', cap === null ? reason : `${reason} ${facts}`);
  }
  return check('spending', cap !== null && spent === null ? 'unknown' : 'pass', facts);
}

function pixelCheck(account: AdAccount, pixels: readonly Pixel[]): AdAccountCheck {
  const chosen = pixels.find(
    (pixel) =>
      pixel.selected && account.pixelExternalIds.includes(pixel.externalId) && pixel.usable,
  );
  if (!chosen) {
    return check(
      'pixel',
      'warning',
      account.pixelExternalIds.length === 0
        ? 'No Pixel is shared with this ad account. Lead ads still run; website results are not tracked.'
        : 'Choose one of this ad account’s Pixels to track website results. Lead ads still run without one.',
    );
  }
  return chosen.warnings.includes('pixel_not_receiving_events')
    ? check(
        'pixel',
        'warning',
        `${chosen.name} has not received events recently. Check that it is installed on your website.`,
      )
    : check('pixel', 'pass', `${chosen.name} is receiving events.`);
}

function pageCheck(account: AdAccount, pages: readonly Page[]): AdAccountCheck {
  const chosen = pages.filter((page) => page.selected && page.usable);
  if (chosen.length === 0) {
    return check('page', 'fail', 'Choose a Facebook Page. Every ad runs from a Page.');
  }
  const linkedIds = account.linkedPageExternalIds;
  const eligible = linkedIds
    ? chosen.filter((page) => linkedIds.includes(page.externalId))
    : chosen;
  const [first] = eligible;
  if (!first) {
    return check(
      'page',
      'fail',
      'Choose a Facebook Page that is linked to this ad account. Every ad runs from a Page.',
    );
  }
  return check(
    'page',
    'pass',
    eligible.length === 1
      ? `Ads run from ${first.name}.`
      : `${String(eligible.length)} Pages chosen; you pick one for each campaign.`,
  );
}

/** The checks for the chosen ad account (one per business, D23). */
export function adAccountHealth(assets: ConnectedAssets, business: Business): AdAccountHealth {
  const account = assets.assets.find(
    (asset): asset is AdAccount => asset.kind === 'ad_account' && asset.selected,
  );
  if (!account) return { status: 'no_account' };
  const pixels = assets.assets.filter((asset): asset is Pixel => asset.kind === 'pixel');
  const pages = assets.assets.filter((asset): asset is Page => asset.kind === 'page');

  const checks = [
    statusCheck(account),
    currencyCheck(account, business),
    timezoneCheck(account, business),
    paymentCheck(account),
    spendingCheck(account, business),
    pixelCheck(account, pixels),
    pageCheck(account, pages),
  ].filter((item) => item !== null);
  const reasons = checks.filter((item) => item.tone === 'fail').map((item) => item.detail);
  return {
    status: 'checked',
    accountName: account.name,
    accountExternalId: account.externalId,
    lastCheckedAt: account.lastCheckedAt ?? null,
    canRunAds: reasons.length === 0,
    reasons,
    checks,
  };
}
