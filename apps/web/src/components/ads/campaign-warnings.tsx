import type { CampaignWarning } from '@marketing-os/contracts';
import { cx } from '@/lib/cx';
import { SpendLimitLink } from './spend-limit-link';

const LOOK: Readonly<Record<CampaignWarning['code'], string>> = {
  no_account_spending_limit: 'bg-brand-tint',
  monthly_limit_near: 'bg-warning-tint',
  monthly_limit_reached: 'bg-danger-tint',
};

/** What the server says about the money of the ad accounts, in its own words. */
export function CampaignWarnings({
  businessId,
  warnings,
}: {
  businessId: string;
  warnings: readonly CampaignWarning[] | undefined;
}) {
  if (warnings === undefined || warnings.length === 0) return null;
  return (
    <ul aria-label="Warnings" className="flex flex-col gap-2">
      {warnings.map(({ code, adAccount, message, nextStep }) => (
        <li
          key={`${code}:${adAccount.externalId}`}
          className={cx('rounded-md p-3 text-body text-fg', LOOK[code])}
        >
          <p className="break-words">
            {/* The server names the account in some of them. */}
            {!message.includes(adAccount.name) && (
              <span className="font-semibold">{adAccount.name}: </span>
            )}
            {message}
          </p>
          <p className="mt-1 font-semibold break-words">{nextStep}</p>
          {code !== 'no_account_spending_limit' && <SpendLimitLink businessId={businessId} />}
        </li>
      ))}
    </ul>
  );
}
