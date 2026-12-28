'use client';

import type { MetaDashboard } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useId } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { OUTCOME_BADGES } from '@/components/leads';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { cx } from '@/lib/cx';
import { formatDateTime, formatMoney, formatPercent } from '@/lib/format';
import { SpendLimitLink } from './spend-limit-link';

/** The running month of each ad account against its limit, whatever days are shown above. */
export function DashboardMonth({
  businessId,
  accounts,
}: {
  businessId: string;
  accounts: MetaDashboard['adAccounts'];
}) {
  const headingId = useId();
  if (accounts.length === 0) return null;
  return (
    <Card aria-labelledby={headingId}>
      <h2 id={headingId} className="text-subtitle font-semibold text-fg">
        This month
      </h2>
      <p className="mt-0.5 text-body text-fg-subtle">
        The whole ad account counts, also campaigns made in Ads Manager. So this can be more than
        the results above.
      </p>
      <ul className="mt-4 grid gap-6 lg:grid-cols-2">
        {accounts.map((account) => (
          <li key={account.externalId} className="min-w-0">
            <Account businessId={businessId} account={account} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Account({
  businessId,
  account: { name, month },
}: {
  businessId: string;
  account: MetaDashboard['adAccounts'][number];
}) {
  const { locale } = useBusiness().business;
  const labelId = useId();
  if (month === null) {
    return (
      <div className="text-body">
        <h3 className="font-semibold break-words text-fg">{name}</h3>
        <p className="mt-1 text-fg-muted">The numbers of this month were not read yet.</p>
      </div>
    );
  }
  const { spent, limit, percentUsed, warningLevel, limitReached, percentOfMonth, projected } =
    month;
  const used = percentUsed === null ? null : formatPercent(percentUsed, locale);
  return (
    <div className="flex flex-col gap-1.5 text-body">
      <h3 className="font-semibold break-words text-fg">{name}</h3>
      <p id={labelId} className="text-fg tabular-nums">
        {limit === null
          ? `${formatMoney(spent, locale)} spent`
          : `${formatMoney(spent, locale)} spent of ${formatMoney(limit, locale)}`}
      </p>
      {percentUsed !== null && used !== null && (
        <div
          role="meter"
          aria-labelledby={labelId}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(percentUsed, 100)}
          aria-valuetext={`${used} of the monthly limit`}
          className="h-2 overflow-hidden rounded-full bg-stroke"
        >
          <div
            className={cx(
              'h-full rounded-full',
              limitReached ? 'bg-danger' : warningLevel === null ? 'bg-brand' : 'bg-warning',
            )}
            style={{ width: `${String(Math.min(percentUsed, 100))}%` }}
          />
        </div>
      )}
      <p className="text-caption text-fg-muted">
        {used !== null && `${used} of the limit is used, and `}
        {formatPercent(percentOfMonth, locale)} of the month has passed. If it goes on like this,
        the month ends at {formatMoney(projected, locale)}.
      </p>
      {limitReached ? (
        <div className="rounded-md bg-danger-tint p-3 text-fg">
          <p className="font-semibold">The monthly limit is reached.</p>
          <p>
            The campaigns of this ad account are paused and on hold. Raise the limit or wait for the
            new month. Then an Owner or Admin has to resume them.
          </p>
          <SpendLimitLink businessId={businessId} />
        </div>
      ) : (
        warningLevel !== null && (
          <div className="rounded-md bg-warning-tint p-3 text-fg">
            <p>
              {formatPercent(warningLevel, locale)} or more of the monthly limit is used. When it is
              reached, the campaigns of this ad account are paused.
            </p>
            <SpendLimitLink businessId={businessId} />
          </div>
        )
      )}
      {limit === null && (
        <div>
          <p className="text-fg-muted">No monthly limit is set.</p>
          <SpendLimitLink businessId={businessId} />
        </div>
      )}
    </div>
  );
}

/** The newest leads, whatever days are shown. The answer has no phone or email: the lead itself does. */
export function DashboardLeads({
  businessId,
  leads,
}: {
  businessId: string;
  leads: MetaDashboard['latestLeads'];
}) {
  const { business } = useBusiness();
  const headingId = useId();
  return (
    <Card aria-labelledby={headingId}>
      <h2 id={headingId} className="text-subtitle font-semibold text-fg">
        Latest leads
      </h2>
      {leads.length === 0 ? (
        <p className="mt-1 text-body text-fg-muted">No leads from Facebook yet.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-3">
          {leads.map((lead) => (
            <li
              key={lead.id}
              className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 text-body"
            >
              <div className="min-w-0">
                <Link
                  href={`/b/${businessId}/leads?leadId=${lead.id}` as Route}
                  className="font-semibold break-words text-brand hover:text-brand-hover"
                >
                  {lead.contact?.name ?? 'Lead without a name'}
                </Link>
                <p className="text-caption break-words text-fg-subtle">
                  {[
                    formatDateTime(lead.submittedAt, business),
                    lead.campaign?.name ?? null,
                    lead.formName,
                  ]
                    .filter((text) => text !== null)
                    .join(' · ')}
                </p>
              </div>
              <Badge tone={OUTCOME_BADGES[lead.contactOutcome].tone}>
                {OUTCOME_BADGES[lead.contactOutcome].label}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
