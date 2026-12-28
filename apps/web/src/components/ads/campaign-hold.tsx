'use client';

import type { CampaignHold as Hold } from '@marketing-os/contracts';
import { useBusiness } from '@/components/business/business-context';
import { formatDateTime } from '@/lib/format';
import { SpendLimitLink } from './spend-limit-link';

/**
 * Why nobody can simply start a campaign again (contracts shared/campaigns.ts; D31). It comes on top of the
 * status, so an active campaign can be on hold too. What lifts it is in the server's own `reason`.
 */
export function CampaignHold({ businessId, hold }: { businessId: string; hold: Hold }) {
  const { business } = useBusiness();
  const who = hold.by.type === 'system' ? null : hold.by.name;
  return (
    <div className="mt-3 rounded-md bg-warning-tint p-3 text-body text-fg">
      <h3 className="font-semibold">On hold</h3>
      <p className="break-words">{hold.reason}</p>
      <p className="mt-1 text-caption text-fg-muted">
        Since {formatDateTime(hold.at, business)}
        {who !== null && `, by ${who}`}
      </p>
      {hold.kind === 'monthly_limit' && <SpendLimitLink businessId={businessId} />}
    </div>
  );
}
