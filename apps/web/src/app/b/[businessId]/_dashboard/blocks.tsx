'use client';

import type {
  DashboardMetaBlock,
  DashboardModuleBlock,
  Money,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useId, type ReactNode } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { formatDateTime, formatMoney, formatNumber, formatPercent } from '@/lib/format';
import { MEANING_CLASS, changeView, valueText, type Meaning } from './model';

export const LINK_CLASS = 'text-body font-semibold text-brand hover:text-brand-hover';

const MODULE_NAMES: Readonly<Record<DashboardModuleBlock['module'], string>> = {
  website: 'Website & Blog',
  messaging: 'WhatsApp & Email',
  social: 'Social media',
};

const META_START = {
  not_connected: {
    text: 'Connect Facebook to run ads and see what they bring in.',
    link: 'Connect Facebook',
  },
  no_campaigns: {
    text: 'Facebook is connected. Create your first campaign to get leads.',
    link: 'Create a campaign',
  },
} as const;

function Block({ title, badge, children }: { title: string; badge?: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <Card aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-subtitle font-semibold text-fg">
          {title}
        </h2>
        {badge !== undefined && <Badge>{badge}</Badge>}
      </div>
      {children}
    </Card>
  );
}

type Compared = {
  value: Money | number | null;
  previous: Money | number | null;
  change: number | null;
};
function Row({ label, number, rise }: { label: string; number: Compared; rise: Meaning }) {
  const { locale } = useBusiness().business;
  const change = changeView(number.change, rise, locale);
  return (
    <div className="flex items-baseline justify-between gap-x-3 py-2">
      <dt className="min-w-0 text-body text-fg-muted">{label}</dt>
      <dd className="shrink-0 text-end">
        <span className="text-body font-semibold text-fg tabular-nums">
          {valueText(number.value, locale)}
        </span>
        {change !== null && (
          <span className={`block text-caption ${MEANING_CLASS[change.meaning]}`}>
            {change.text}
          </span>
        )}
      </dd>
    </div>
  );
}

export function MetaBlock({ block }: { block: DashboardMetaBlock }) {
  const { business } = useBusiness();
  const { locale } = business;
  const { status, link, currencies, budgets, syncedAt } = block;
  if (status !== 'ready') {
    const { text, link: label } = META_START[status];
    return (
      <Block title="Meta Ads" badge="Not set up yet">
        <p className="text-body text-fg-muted">{text}</p>
        {link !== null && (
          <Link href={link as Route} className={LINK_CLASS}>
            {label}
          </Link>
        )}
      </Block>
    );
  }
  return (
    <Block title="Meta Ads">
      {currencies.length === 0 && (
        <p className="text-body text-fg-muted">No numbers in this period.</p>
      )}
      {currencies.map(({ currency, spend, leads, costPerLead, best, worst }) => (
        <div key={currency}>
          {currencies.length > 1 && (
            <h3 className="text-body font-semibold text-fg">In {currency}</h3>
          )}
          <dl className="flex flex-col divide-y divide-stroke">
            <Row label="Spent" number={spend} rise="neutral" />
            <Row label="Leads, as Facebook counts them" number={leads} rise="better" />
            <Row label="Cost per lead" number={costPerLead} rise="worse" />
          </dl>
          {[
            { label: 'Best', campaign: best },
            { label: 'Worst', campaign: worst },
          ].map(
            ({ label, campaign }) =>
              campaign !== null && (
                <p key={label} className="text-caption break-words text-fg-muted">
                  {label}:{' '}
                  <Link
                    href={`/b/${business.id}/ads/campaigns/${campaign.campaignId}` as Route}
                    className="font-semibold text-brand hover:text-brand-hover"
                  >
                    {campaign.name}
                  </Link>
                  , {formatMoney(campaign.costPerLead, locale)} per lead,{' '}
                  {formatNumber(campaign.leads, locale)} leads
                </p>
              ),
          )}
        </div>
      ))}
      {budgets.map((budget) => (
        <Budget key={`${budget.adAccountName}:${budget.spent.currency}`} budget={budget} />
      ))}
      {link !== null && (
        <Link href={link as Route} className={LINK_CLASS}>
          Open the Meta Ads dashboard
        </Link>
      )}
      <p className="text-caption text-fg-subtle">
        {syncedAt === null
          ? 'We read the numbers from Facebook once an hour.'
          : `Read from Facebook ${formatDateTime(syncedAt, business)}.`}
      </p>
    </Block>
  );
}

function Budget({ budget }: { budget: DashboardMetaBlock['budgets'][number] }) {
  const { locale } = useBusiness().business;
  const labelId = useId();
  const { adAccountName, spent, limit, percentUsed } = budget;
  const used = percentUsed === null ? null : formatPercent(percentUsed, locale);
  return (
    <div className="flex flex-col gap-1">
      <p id={labelId} className="text-caption break-words text-fg-muted">
        {adAccountName}, this month: {formatMoney(spent, locale)} spent
        {limit === null ? ', no limit set' : ` of ${formatMoney(limit, locale)} (${used ?? ''})`}
      </p>
      {percentUsed !== null && (
        <div
          role="meter"
          aria-labelledby={labelId}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(percentUsed, 100)}
          aria-valuetext={`${used ?? ''} of the monthly limit`}
          className="h-2 overflow-hidden rounded-full bg-stroke"
        >
          <div
            className={
              percentUsed >= 100
                ? 'h-full bg-danger'
                : percentUsed >= 80
                  ? 'h-full bg-warning'
                  : 'h-full bg-brand'
            }
            style={{ width: `${String(Math.min(percentUsed, 100))}%` }}
          />
        </div>
      )}
    </div>
  );
}

/** More of these is not good news. */
const NOT_BETTER: Readonly<Record<string, Meaning>> = { unsubscribes: 'worse', spend: 'neutral' };

export function ModuleBlock({ block }: { block: DashboardModuleBlock }) {
  const { module, status, nextStep, link, metrics } = block;
  const name = MODULE_NAMES[module];
  if (status === 'not_set_up') {
    return (
      <Block title={name} badge="Not set up yet">
        <p className="text-body text-fg-muted">{nextStep}</p>
        {link !== null && (
          <Link href={link as Route} className={LINK_CLASS}>
            Set it up
          </Link>
        )}
      </Block>
    );
  }
  return (
    <Block title={name}>
      <dl className="flex flex-col divide-y divide-stroke">
        {metrics.map(({ key, label, count, money }) => {
          const number = count ?? money;
          if (number === null) return null;
          const currency = money?.value?.currency ?? '';
          return (
            <Row
              key={`${key}:${currency}`}
              label={label}
              number={number}
              rise={NOT_BETTER[key] ?? 'better'}
            />
          );
        })}
      </dl>
      {link !== null && (
        <Link href={link as Route} className={LINK_CLASS}>
          Open {name}
        </Link>
      )}
    </Block>
  );
}
