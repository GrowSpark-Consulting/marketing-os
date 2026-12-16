'use client';

import { type ReactNode } from 'react';
import { AllowanceBanner, forgetWarningDismissed, warningDismissalKey } from '@/components/ai';
import { rememberWarningDismissed } from '@/components/ai/allowance-dismissal';
import { Button } from '@/components/ui/button';

// SAMPLE DATA for design review only: made-up business IDs and periods, not real usage. Nothing is
// stored until you dismiss a sample warning (or press "Mark as dismissed"); "Reset sample
// dismissals" removes the sample keys again.

const PERIOD = '2026-11-30T18:30:00.000Z';
const SAMPLE = {
  warning: 'sample-business-warning',
  dismissed: 'sample-business-dismissed',
} as const;

function Example({ label, note, children }: { label: string; note: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-caption font-semibold text-fg-muted">{label}</p>
      {children}
      <p className="text-caption text-fg-subtle">{note}</p>
    </div>
  );
}

export function AllowanceBannerDemo() {
  return (
    <div className="flex flex-col gap-5">
      <Example label="Normal (level ok, 41%)" note="No banner below the warning level.">
        <AllowanceBanner
          level="ok"
          percentUsed={41.2}
          businessId="sample-business-ok"
          periodStart={PERIOD}
          locale="en-IN"
        />
      </Example>
      <Example
        label="80% warning (level warning, 82.4%)"
        note="Dismissible; remembered for this sample business and billing period."
      >
        <AllowanceBanner
          level="warning"
          percentUsed={82.4}
          businessId={SAMPLE.warning}
          periodStart={PERIOD}
          locale="en-IN"
        />
      </Example>
      <Example
        label="Dismissed warning (level warning, 86%)"
        note="Press “Mark as dismissed” to simulate an earlier dismissal for this sample business and period: the banner disappears and stays hidden after a reload."
      >
        <AllowanceBanner
          level="warning"
          percentUsed={86}
          businessId={SAMPLE.dismissed}
          periodStart={PERIOD}
          locale="en-IN"
        />
        <div>
          <Button
            size="sm"
            onClick={() => {
              rememberWarningDismissed(warningDismissalKey(SAMPLE.dismissed, PERIOD));
            }}
          >
            Mark as dismissed
          </Button>
        </div>
      </Example>
      <Example label="100% reached (level reached, 100%)" note="Cannot be dismissed.">
        <AllowanceBanner
          level="reached"
          percentUsed={100}
          businessId="sample-business-reached"
          periodStart={PERIOD}
          locale="en-IN"
        />
      </Example>
      <Example
        label="Above 100% (level reached, 134.2%)"
        note="The true percentage is shown; light and medium tasks keep running."
      >
        <AllowanceBanner
          level="reached"
          percentUsed={134.2}
          businessId="sample-business-over"
          periodStart={PERIOD}
          locale="en-IN"
        />
      </Example>
      <div>
        <Button
          size="sm"
          onClick={() => {
            forgetWarningDismissed(warningDismissalKey(SAMPLE.warning, PERIOD));
            forgetWarningDismissed(warningDismissalKey(SAMPLE.dismissed, PERIOD));
          }}
        >
          Reset sample dismissals
        </Button>
      </div>
    </div>
  );
}
