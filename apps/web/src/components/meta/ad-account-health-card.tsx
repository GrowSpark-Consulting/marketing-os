import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { formatDateTime } from '@/lib/format';
import type { AdAccountHealth, CheckTone } from './ad-account-checks';

export type AdAccountHealthCardProps = {
  health: AdAccountHealth;
  business: { locale: string; timezone: string };
};

const TONE_BADGES: Readonly<Record<CheckTone, { label: string; tone: BadgeTone }>> = {
  pass: { label: 'OK', tone: 'success' },
  warning: { label: 'Check', tone: 'warning' },
  fail: { label: 'Blocks ads', tone: 'danger' },
  unknown: { label: 'Unknown', tone: 'neutral' },
};

/**
 * Whether the chosen ad account can run ads, and each check behind the answer (Day 15): status,
 * currency, time zone, payment method, Pixel and Page. The reasons ads cannot run come first, so
 * the fix is the first thing read. Display only: the checks come from the last sync, and Refresh
 * on the page runs them again.
 */
export function AdAccountHealthCard({ health, business }: AdAccountHealthCardProps) {
  if (health.status === 'no_account') {
    return (
      <Card>
        <CardHeader
          title="Can ads run?"
          description="Choose an ad account below and save to see its checks."
        />
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader
        title="Can ads run?"
        description={`${health.accountName} · ${health.accountExternalId}`}
        actions={
          health.canRunAds ? (
            <Badge tone="success">Ready for ads</Badge>
          ) : (
            <Badge tone="danger">Ads cannot run</Badge>
          )
        }
      />
      {health.reasons.length > 0 && (
        <div role="alert" className="mb-3 rounded-md border border-danger bg-danger-tint p-3">
          <p className="text-body font-semibold text-fg">
            {health.reasons.length === 1
              ? 'Fix this before ads can run:'
              : `Fix these ${String(health.reasons.length)} things before ads can run:`}
          </p>
          <ul className="mt-1 list-disc ps-5 text-body text-fg">
            {health.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      <ul aria-label="Ad account checks" className="flex flex-col divide-y divide-stroke">
        {health.checks.map((check) => {
          const badge = TONE_BADGES[check.tone];
          return (
            <li
              key={check.id}
              aria-label={check.label}
              className="flex flex-wrap items-start justify-between gap-2 py-2"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-body font-semibold text-fg">{check.label}</p>
                <p className="text-small text-fg-muted">{check.detail}</p>
              </div>
              <Badge tone={badge.tone}>{badge.label}</Badge>
            </li>
          );
        })}
      </ul>
      {health.lastCheckedAt !== null && (
        <p className="mt-2 text-caption text-fg-subtle">
          Last checked with Facebook {formatDateTime(health.lastCheckedAt, business)}
        </p>
      )}
    </Card>
  );
}
