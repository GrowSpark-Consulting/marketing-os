'use client';

import { useId } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorIcon } from '@/components/ui/icons';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { describeError } from '@/lib/api/errors';
import type { DataState } from '@/lib/api/hooks';
import { cx } from '@/lib/cx';
import { formatDateRange, formatPercent } from '@/lib/format';
import { ALLOWANCE_LABEL, ALLOWANCE_TONE, meterFill, type AllowanceLevel } from './allowance';
import { finiteOrNull, isUsageEmpty, knownLevel, type AiUsage } from './usage';
import { Credits } from './credits';
import { UsageByDay } from './usage-by-day';
import { UsageByFeature } from './usage-by-feature';

export type AiUsageCardProps = {
  /** The same loading / error / success shape as useApiData, so a data hook plugs straight in. */
  state: DataState<AiUsage>;
  /** Shown as "Try again" in the error state. */
  onRetry?: (() => void) | undefined;
  /** The business's locale and timezone (CLAUDE.md rule 15). */
  locale: string;
  timezone: string;
  title?: string;
  className?: string | undefined;
};

const METER_FILL: Record<AllowanceLevel, string> = {
  ok: 'bg-brand',
  warning: 'bg-warning',
  reached: 'bg-danger',
};

/**
 * The business's AI credits for the billing period: used, allowance, percent and remaining, then
 * credits by feature and by day. It only displays what the server sends: the level (and so the
 * colour and status) comes from the server, and nothing here allows or blocks AI work.
 *
 * Responsive to its own width (container queries), so it fits a dashboard column or a full page.
 */
export function AiUsageCard({
  state,
  onRetry,
  locale,
  timezone,
  title = 'AI usage',
  className,
}: AiUsageCardProps) {
  const titleId = useId();
  const usage = state.status === 'success' ? state.data : undefined;
  const level = usage ? knownLevel(usage.level) : null;
  const period = usage
    ? formatDateRange(usage.periodStart, usage.periodEnd, { locale, timezone })
    : null;

  return (
    <Card aria-labelledby={titleId} className={cx('@container min-w-0', className)}>
      <CardHeader
        title={<span id={titleId}>{title}</span>}
        description={period ? `Credits for ${period}` : 'Credits for this billing period'}
        actions={level && <Badge tone={ALLOWANCE_TONE[level]}>{ALLOWANCE_LABEL[level]}</Badge>}
      />

      {state.status === 'loading' && <UsageSkeleton />}

      {state.status === 'error' && (
        <EmptyState
          className="py-6"
          icon={<ErrorIcon />}
          title="AI usage could not be loaded"
          description={describeError(state.error)}
          action={onRetry && <Button onClick={onRetry}>Try again</Button>}
        />
      )}

      {usage && <UsageBody usage={usage} level={level} locale={locale} />}
    </Card>
  );
}

function UsageBody({
  usage,
  level,
  locale,
}: {
  usage: AiUsage;
  level: AllowanceLevel | null;
  locale: string;
}) {
  const meterLabelId = useId();
  const percent = finiteOrNull(usage.percentUsed);
  const percentText = formatPercent(percent ?? Number.NaN, locale);

  return (
    <>
      <dl className="grid grid-cols-1 gap-4 @sm:grid-cols-3">
        <Stat label="Used" value={usage.creditsUsed} locale={locale} />
        <Stat label="Monthly allowance" value={usage.allowanceCredits} locale={locale} />
        <Stat label="Remaining" value={usage.creditsRemaining} locale={locale} />
      </dl>

      <div className="mt-5">
        <div className="flex items-baseline justify-between gap-3 text-body">
          <span id={meterLabelId} className="text-fg-muted">
            Allowance used
          </span>
          <span className="font-semibold text-fg tabular-nums">{percentText}</span>
        </div>
        <div
          role="meter"
          aria-labelledby={meterLabelId}
          aria-valuemin={0}
          aria-valuemax={100}
          // The bar is capped at 100; the text value is the true percentage (can be above 100).
          aria-valuenow={meterFill(percent ?? 0)}
          aria-valuetext={
            percent === null ? 'Not available' : `${percentText} of the monthly allowance used`
          }
          className="mt-1.5 h-2 overflow-hidden rounded-full bg-stroke"
        >
          <div
            className={cx('h-full rounded-full', level ? METER_FILL[level] : 'bg-fg-muted')}
            style={{ width: `${meterFill(percent ?? 0)}%` }}
          />
        </div>
      </div>

      {isUsageEmpty(usage) ? (
        <EmptyState
          className="mt-4 py-6"
          title="No AI usage yet this billing period"
          description="Credits used by AI features will appear here, by feature and by day."
        />
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-6 @2xl:grid-cols-2 @2xl:gap-8">
          <UsageByFeature features={usage.byFeature} locale={locale} />
          <UsageByDay days={usage.byDay} locale={locale} />
        </div>
      )}
    </>
  );
}

function Stat({ label, value, locale }: { label: string; value: number | null; locale: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-fg-subtle">{label}</dt>
      <dd className="mt-0.5 text-body tabular-nums">
        <Credits value={value} locale={locale} valueClassName="text-title-2" />
      </dd>
    </div>
  );
}

function UsageSkeleton() {
  return (
    <SkeletonGroup label="Loading AI usage…">
      <div className="grid grid-cols-1 gap-4 @sm:grid-cols-3">
        {[0, 1, 2].map((key) => (
          <div key={key}>
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-2 h-7 w-28" />
          </div>
        ))}
      </div>
      <Skeleton className="mt-5 h-2 w-full rounded-full" />
      <div className="mt-6 grid grid-cols-1 gap-6 @2xl:grid-cols-2 @2xl:gap-8">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
    </SkeletonGroup>
  );
}
