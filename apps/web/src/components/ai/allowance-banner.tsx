'use client';

import { useState, useSyncExternalStore } from 'react';
import { formatPercent } from '@/lib/format';
import { AiMessage } from './ai-message';
import type { AllowanceLevel } from './allowance';
import {
  isWarningDismissed,
  rememberWarningDismissed,
  subscribeToDismissals,
  warningDismissalKey,
} from './allowance-dismissal';
import { finiteOrNull, knownLevel } from './usage';

export type AllowanceBannerProps = {
  /** The server's allowance level. The banner never works it out from the percentage. */
  level: AllowanceLevel | null | undefined;
  /** The server's exact percent used (can be above 100). Display only. */
  percentUsed: number | null | undefined;
  /** The business in the URL; part of the dismissal key. */
  businessId: string | null | undefined;
  /** The server's billing period start; the period part of the dismissal key. */
  periodStart: string | null | undefined;
  locale: string;
  className?: string | undefined;
};

/**
 * The allowance banner for the current business (V1 plan 9.8): nothing at `ok`, a dismissible
 * warning at `warning` (80%), and a banner that cannot be dismissed at `reached` (100%). One
 * component, one banner at most, so the two can never show together.
 *
 * Display only: dismissing hides the warning in this browser, and nothing here allows or blocks
 * AI work. The "AI is paused" banner (Day 5) is a separate component.
 */
export function AllowanceBanner({
  level,
  percentUsed,
  businessId,
  periodStart,
  locale,
  className,
}: AllowanceBannerProps) {
  const known = knownLevel(level);
  const percent = finiteOrNull(percentUsed);
  const percentText = percent === null ? null : formatPercent(percent, locale);

  if (known === 'warning') {
    return (
      <AllowanceWarningBanner
        percentText={percentText}
        businessId={businessId}
        periodStart={periodStart}
        className={className}
      />
    );
  }
  if (known === 'reached') {
    return <AllowanceReachedBanner percentText={percentText} className={className} />;
  }
  return null;
}

// Before hydration there is no storage to read: render no warning on the server, so a dismissed
// warning never flashes; it appears right after hydration when it was not dismissed.
const SERVER_SNAPSHOT = () => true;

function AllowanceWarningBanner({
  percentText,
  businessId,
  periodStart,
  className,
}: {
  percentText: string | null;
  businessId: string | null | undefined;
  periodStart: string | null | undefined;
  className?: string | undefined;
}) {
  const key = warningDismissalKey(businessId, periodStart);
  const stored = useSyncExternalStore(
    subscribeToDismissals,
    () => isWarningDismissed(key),
    SERVER_SNAPSHOT,
  );
  // Fallback when the dismissal cannot be stored (no key, or storage unavailable): hide it on
  // this screen only. Tied to the identity, so another business or period shows it again.
  const identity = `${businessId ?? ''}|${periodStart ?? ''}`;
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);

  if (stored || hiddenFor === identity) return null;

  return (
    <AiMessage
      tone="warning"
      role="status"
      label="AI allowance"
      className={className}
      title={
        percentText
          ? `You have used ${percentText} of your monthly AI allowance`
          : 'You are close to your monthly AI allowance'
      }
      dismissLabel="Dismiss the AI allowance warning"
      onDismiss={() => {
        rememberWarningDismissed(key);
        setHiddenFor(identity);
      }}
    >
      Once it is used up, heavy AI tasks such as a full website or bulk blog posts may be blocked
      until the allowance resets.
    </AiMessage>
  );
}

function AllowanceReachedBanner({
  percentText,
  className,
}: {
  percentText: string | null;
  className?: string | undefined;
}) {
  return (
    <AiMessage
      tone="danger"
      role="status"
      label="AI allowance"
      className={className}
      title={
        percentText
          ? `Your monthly AI allowance is used up (${percentText} used)`
          : 'Your monthly AI allowance is used up'
      }
    >
      Heavy AI tasks, such as a full website or bulk blog posts, may be blocked until the allowance
      resets. This limit applies to heavy tasks only.
    </AiMessage>
  );
}
