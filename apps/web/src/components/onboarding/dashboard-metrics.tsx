import type { DashboardSummary } from '@marketing-os/contracts';
import { formatMoney } from '@/lib/format';

export type DashboardMetricsProps = {
  metrics: DashboardSummary['metrics'];
  locale: string;
};

/**
 * This month's figures from GET …/dashboard/summary, shown in the dashboard's Results card once
 * `hasActivity` is true. Money is formatted from minor units in its own currency (rule 16).
 */
export function DashboardMetrics({ metrics, locale }: DashboardMetricsProps) {
  const count = new Intl.NumberFormat(locale);
  const rows: readonly { label: string; value: string }[] = [
    { label: 'Contacts', value: count.format(metrics.contacts) },
    { label: 'New leads this month', value: count.format(metrics.newLeadsThisMonth) },
    { label: 'New customers this month', value: count.format(metrics.customersThisMonth) },
    { label: 'Revenue this month', value: formatMoney(metrics.revenueThisMonth, locale) },
    { label: 'Ad spend this month', value: formatMoney(metrics.adSpendThisMonth, locale) },
  ];
  return (
    <dl className="flex flex-col divide-y divide-stroke">
      {rows.map((row) => (
        <div key={row.label} className="flex items-baseline justify-between gap-3 py-2">
          <dt className="text-caption text-fg-muted">{row.label}</dt>
          <dd className="text-body font-semibold text-fg tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
