/**
 * Ad account checks (V1 plan 3.1 step 5; Week 3 plan day 15, built early on day 13; D23). Maps
 * Meta's numbers to our contract words. Codes from the Marketing API ad account reference (read
 * 23 Dec 2026):
 *
 * account_status: 1 ACTIVE, 2 DISABLED, 3 UNSETTLED, 7 PENDING_RISK_REVIEW, 8 PENDING_SETTLEMENT,
 * 9 IN_GRACE_PERIOD, 100 PENDING_CLOSURE, 101 CLOSED (201 ANY_ACTIVE and 202 ANY_CLOSED are filters,
 * never an account's status).
 *
 * disable_reason: 0 NONE, 1 ADS_INTEGRITY_POLICY, 2 ADS_IP_REVIEW, 3 RISK_PAYMENT,
 * 4 GRAY_ACCOUNT_SHUT_DOWN, 5 ADS_AFC_REVIEW, 6 BUSINESS_INTEGRITY_RAR, 7 PERMANENT_CLOSE,
 * 8 UNUSED_RESELLER_ACCOUNT, 9 UNUSED_ACCOUNT, 10 UMBRELLA_AD_ACCOUNT,
 * 11 BUSINESS_MANAGER_INTEGRITY_POLICY, 12 MISREPRESENTED_AD_ACCOUNT, 13 AOAB_DESHARE_LEGAL_ENTITY,
 * 14 CTX_THREAD_REVIEW, 15 COMPROMISED_AD_ACCOUNT.
 *
 * Money: `spend_cap` is "specified in basic unit of the currency, for example 'cents' for USD", so
 * it is already our minor units (rule 16); "0" means no spend cap. `amount_spent` is "with respect to
 * spend_cap", read in the same unit (to confirm against the live account on day 13/15, D23).
 */
import type {
  AdAccountCannotRunReason,
  AdAccountStatus,
  MetaDisableReason,
} from '@marketing-os/contracts';
import type { AdAccountNode } from './graph.js';

/** D23's status mapping (unchanged). */
export function adAccountStatusOf(code: number): AdAccountStatus {
  switch (code) {
    case 1:
      return 'active';
    case 2:
      return 'disabled';
    case 3:
    case 8:
    case 9:
      return 'payment_issue';
    case 7:
      return 'under_review';
    case 100:
      return 'closing';
    case 101:
      return 'closed';
    default:
      return 'unknown';
  }
}

const DISABLE_REASONS: Readonly<Record<number, MetaDisableReason>> = {
  1: 'ads_integrity_policy',
  2: 'ads_ip_review',
  3: 'risk_payment',
  4: 'gray_account_shut_down',
  5: 'ads_afc_review',
  6: 'business_integrity_rar',
  7: 'permanent_close',
  8: 'unused_reseller_account',
  9: 'unused_account',
  10: 'umbrella_ad_account',
  11: 'business_manager_integrity_policy',
  12: 'misrepresented_ad_account',
  13: 'aoab_deshare_legal_entity',
  14: 'ctx_thread_review',
  15: 'compromised_ad_account',
};

export function disableReasonOf(code: number | undefined): MetaDisableReason | null {
  if (code === undefined || code === 0) return null;
  return DISABLE_REASONS[code] ?? 'other';
}

/** Plain words for Meta's reason (ours; Meta's own text is never shown). */
export const DISABLE_REASON_TEXT: Readonly<Record<MetaDisableReason, string>> = {
  ads_integrity_policy: 'Facebook disabled it because ads did not follow its advertising policies.',
  ads_ip_review: 'Facebook disabled it during an intellectual-property review.',
  risk_payment: 'Facebook disabled it because of a payment risk.',
  gray_account_shut_down: 'Facebook shut it down after flagging unusual activity.',
  ads_afc_review: 'Facebook disabled it during an account review.',
  business_integrity_rar: 'Facebook disabled it after a business integrity review.',
  permanent_close: 'The account was closed for good.',
  unused_reseller_account: 'Facebook closed it as an unused reseller account.',
  unused_account: 'Facebook closed it because it was not used.',
  umbrella_ad_account: 'Facebook disabled it as an umbrella ad account.',
  business_manager_integrity_policy:
    'Facebook disabled it because the business portfolio did not follow its policies.',
  misrepresented_ad_account: 'Facebook disabled it for misrepresenting the advertiser.',
  aoab_deshare_legal_entity: 'Facebook removed it from the legal entity that shared it.',
  ctx_thread_review: 'Facebook disabled it during a messaging-ads review.',
  compromised_ad_account: 'Facebook disabled it because it may have been compromised.',
  other: 'Facebook disabled it for a reason it did not specify.',
};

const STATUS_REASON: Readonly<Record<number, AdAccountCannotRunReason>> = {
  2: 'disabled',
  3: 'unsettled_payment',
  8: 'unsettled_payment',
  9: 'in_grace_period',
  7: 'pending_review',
  100: 'pending_closure',
  101: 'closed',
};

/** Plain words for each reason, and what to do next. */
export const CANNOT_RUN_TEXT: Readonly<
  Record<AdAccountCannotRunReason, { reason: string; nextStep: string }>
> = {
  disabled: {
    reason: 'Facebook has disabled this ad account.',
    nextStep:
      'Open Account Quality in Meta Business Suite to see the details and request a review, or choose another ad account.',
  },
  unsettled_payment: {
    reason: 'This ad account has an unpaid balance on Facebook.',
    nextStep: 'Pay the outstanding balance in Ads Manager → Billing, then press Refresh.',
  },
  in_grace_period: {
    reason: 'A payment on this ad account failed and Facebook gave a short grace period.',
    nextStep:
      'Update the payment method in Ads Manager → Billing before ads stop, then press Refresh.',
  },
  pending_review: {
    reason: 'Facebook is reviewing this ad account.',
    nextStep: 'Wait for Facebook to finish the review (usually within a day), then press Refresh.',
  },
  pending_closure: {
    reason: 'This ad account is being closed on Facebook.',
    nextStep:
      'Choose another ad account, or reopen this one in Ads Manager if it was closed by mistake.',
  },
  closed: {
    reason: 'This ad account is closed on Facebook.',
    nextStep: 'Choose another ad account.',
  },
  no_payment_method: {
    reason: 'This ad account has no payment method on Facebook.',
    nextStep: 'Add a payment method in Ads Manager → Billing, then press Refresh.',
  },
  spend_cap_reached: {
    reason: 'This ad account has reached its spending limit on Facebook.',
    nextStep:
      'Raise or remove the account spending limit in Ads Manager → Billing, then press Refresh.',
  },
  other: {
    reason: 'Facebook reported a status Marketing OS does not recognise.',
    nextStep: 'Check the ad account in Ads Manager, then press Refresh.',
  },
};

/** Minor units from Meta's numeric string; null for a missing, zero or unsafe value. */
function minorUnits(value: string | undefined, zeroIsNull: boolean): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) return null;
  if (zeroIsNull && n === 0) return null;
  return n;
}

export interface AdAccountCheck {
  accountStatus: AdAccountStatus;
  currency: string;
  timezone: string | null;
  /** null when we could not see it (no MANAGE task on the account). */
  hasPaymentMethod: boolean | null;
  spendCapMinor: number | null;
  amountSpentMinor: number | null;
  disableReason: MetaDisableReason | null;
  canRunAds: boolean;
  cannotRunReason: AdAccountCannotRunReason | null;
  metaReasonText: string | null;
  nextStep: string | null;
}

/**
 * The checks for one ad account node. `funding_source` needs the MANAGE task: when it is missing
 * and the token has MANAGE (`user_tasks`), there is no payment method; without MANAGE we cannot tell.
 */
export function checkAdAccount(node: AdAccountNode): AdAccountCheck {
  const status = adAccountStatusOf(node.account_status);
  const hasManage = node.user_tasks?.includes('MANAGE') === true;
  const hasPaymentMethod =
    node.funding_source !== undefined && node.funding_source !== '0'
      ? true
      : hasManage
        ? false
        : null;
  const spendCapMinor = minorUnits(node.spend_cap, true);
  const amountSpentMinor = minorUnits(node.amount_spent, false);
  const disableReason = disableReasonOf(node.disable_reason);

  let cannotRunReason: AdAccountCannotRunReason | null;
  if (node.account_status === 1) {
    if (hasPaymentMethod === false) cannotRunReason = 'no_payment_method';
    else if (
      spendCapMinor !== null &&
      amountSpentMinor !== null &&
      amountSpentMinor >= spendCapMinor
    ) {
      cannotRunReason = 'spend_cap_reached';
    } else cannotRunReason = null;
  } else {
    cannotRunReason = STATUS_REASON[node.account_status] ?? 'other';
  }

  const text = cannotRunReason === null ? null : CANNOT_RUN_TEXT[cannotRunReason];
  const metaReasonText =
    cannotRunReason === 'disabled' && disableReason !== null
      ? DISABLE_REASON_TEXT[disableReason]
      : (text?.reason ?? null);

  return {
    accountStatus: status,
    currency: node.currency,
    timezone: node.timezone_name ?? null,
    hasPaymentMethod,
    spendCapMinor,
    amountSpentMinor,
    disableReason,
    canRunAds: cannotRunReason === null,
    cannotRunReason,
    metaReasonText,
    nextStep: text?.nextStep ?? null,
  };
}
