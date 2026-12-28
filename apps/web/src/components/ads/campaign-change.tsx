import type { Campaign } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useBusiness } from '@/components/business/business-context';
import { cx } from '@/lib/cx';
import { formatDateTime, formatMoney } from '@/lib/format';
import { CHANGE_FAILED, CHANGE_WAITS, CHANGING, OUTSIDE_FIELDS } from './campaign-status-model';

/** A pause, resume or new budget: on its way, refused, or waiting for an Owner or Admin. */
export function CampaignChange({
  businessId,
  campaign,
}: {
  businessId: string;
  campaign: Pick<Campaign, 'change' | 'pendingApproval' | 'outsideChange'>;
}) {
  const { business } = useBusiness();
  const { change, pendingApproval = null, outsideChange = null } = campaign;
  return (
    <>
      {change?.status === 'in_progress' && (
        <p className="mt-3 text-body text-fg">
          <span className="font-semibold">{CHANGING[change.kind]}</span>{' '}
          {change.budget !== null && `New budget: ${formatMoney(change.budget, business.locale)}. `}
          The status and the budget change here when Facebook has said yes.
        </p>
      )}
      {change?.status === 'failed' && (
        <div
          role="alert"
          className={cx(
            'mt-3 rounded-md p-3 text-body text-fg',
            change.kind === 'pause' ? 'bg-danger-tint' : 'bg-warning-tint',
          )}
        >
          <p className={cx('font-semibold', change.kind === 'pause' && 'text-danger-fg')}>
            {CHANGE_FAILED[change.kind]}
          </p>
          {change.message !== null && <p className="mt-1 break-words">{change.message}</p>}
          {change.nextStep !== null && (
            <p className="mt-1 font-semibold break-words">{change.nextStep}</p>
          )}
        </div>
      )}
      {pendingApproval !== null && (
        <p className="mt-3 rounded-md bg-warning-tint p-3 text-body text-fg">
          {CHANGE_WAITS[pendingApproval.change]}{' '}
          <Link
            href={`/b/${businessId}/approvals?approvalId=${pendingApproval.id}` as Route}
            className="font-semibold text-brand hover:text-brand-hover"
          >
            Open the approval
          </Link>
        </p>
      )}
      {outsideChange !== null && (
        <p className="mt-3 text-caption text-fg-subtle">
          Changed in Meta Ads Manager (
          {outsideChange.fields.map((field) => OUTSIDE_FIELDS[field]).join(', ')}), found{' '}
          {formatDateTime(outsideChange.at, business)}. You see the new values here.
        </p>
      )}
    </>
  );
}
