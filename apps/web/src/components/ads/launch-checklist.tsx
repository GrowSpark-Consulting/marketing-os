'use client';

import type { CampaignDraft, ChecklistItem, ChecklistStatus } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ErrorIcon, SuccessIcon, WarningIcon } from '@/components/ui/icons';
import { cx } from '@/lib/cx';
import type { EditableStep } from '@/lib/api/endpoints-campaigns';
import { SubmitCampaign } from './submit-campaign';

export const CHECK_BADGES: Readonly<Record<ChecklistStatus, { label: string; tone: BadgeTone }>> = {
  pass: { label: 'OK', tone: 'success' },
  warning: { label: 'Worth a look', tone: 'warning' },
  fail: { label: 'Must be fixed', tone: 'danger' },
};
const ICONS = {
  pass: { Icon: SuccessIcon, color: 'text-success' },
  warning: { Icon: WarningIcon, color: 'text-warning-fg' },
  fail: { Icon: ErrorIcon, color: 'text-danger' },
} as const;

const PLACES: Readonly<Record<NonNullable<ChecklistItem['fixIn']>, string>> = {
  campaign: 'Open step 1',
  ad_set: 'Open step 2',
  ad: 'Open step 3',
  lead_collection: 'Open step 4',
  connected_accounts: 'Open Connected accounts',
  spend_limit: 'Open the spend limit',
};

export type LaunchChecklistProps = {
  businessId: string;
  draft: CampaignDraft;
  /** Editors and up: "Check again" and "Submit". */
  canEdit: boolean;
  /** An Editor's submit waits for an Owner or Admin. */
  needsApproval: boolean;
  checking: boolean;
  error: string | null;
  onCheckAgain: () => void;
  onOpenStep: (step: EditableStep) => void;
  onOpenSpendLimit: () => void;
  /** Reads the draft again: before a submit, and after a refused one. */
  onReread: () => Promise<CampaignDraft>;
};

/** Step 6: what still stops this campaign, exactly as the server lists it. */
export function LaunchChecklist({
  businessId,
  draft,
  canEdit,
  needsApproval,
  checking,
  error,
  onCheckAgain,
  onOpenStep,
  onOpenSpendLimit,
  onReread,
}: LaunchChecklistProps) {
  const { checklist } = draft;
  if (checklist === undefined) return null;
  const { ready, items } = checklist;
  // A missing payment method is still to be fixed, but the campaign can be submitted without it.
  const canSubmit = checklist.canSubmit ?? ready;
  const open = items.filter(({ status }) => status === 'fail').length;
  const goTo = ({ fixIn, label }: ChecklistItem) => {
    if (fixIn === null) return null;
    const name = `${PLACES[fixIn]}: ${label}`;
    if (fixIn === 'connected_accounts') {
      return (
        <Link
          href={`/b/${businessId}/settings/connections` as Route}
          aria-label={name}
          className="text-body font-semibold text-brand hover:text-brand-hover"
        >
          {PLACES[fixIn]}
        </Link>
      );
    }
    return (
      <Button
        size="sm"
        aria-label={name}
        onClick={() => {
          if (fixIn === 'spend_limit') onOpenSpendLimit();
          else onOpenStep(fixIn);
        }}
      >
        {PLACES[fixIn]}
      </Button>
    );
  };

  return (
    <>
      <Card>
        <CardHeader
          title="Before you publish"
          description={
            ready
              ? 'Nothing stops this campaign.'
              : canSubmit
                ? 'You can submit it now. It is switched on only after the payment method is there.'
                : open === 1
                  ? 'One thing must be fixed first.'
                  : `${String(open)} things must be fixed first.`
          }
          actions={
            canEdit && (
              <Button disabled={checking} aria-busy={checking || undefined} onClick={onCheckAgain}>
                {checking ? 'Checking…' : 'Check again'}
              </Button>
            )
          }
        />
        {error !== null && (
          <p role="alert" className="mb-3 text-body text-danger-fg">
            {error}
          </p>
        )}
        <ul aria-label="Checklist" className="flex flex-col divide-y divide-stroke">
          {items.map((item) => {
            const { Icon, color } = ICONS[item.status];
            const badge = CHECK_BADGES[item.status];
            return (
              <li
                key={item.key}
                aria-label={item.label}
                className="flex flex-wrap items-start gap-3 py-3"
              >
                <Icon className={cx('mt-0.5', color)} />
                <div className="min-w-0 flex-1 basis-52">
                  <p className="flex flex-wrap items-center gap-2 text-body font-semibold text-fg">
                    {item.label}
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                  </p>
                  <p className="text-body break-words text-fg-muted">{item.reason}</p>
                  {item.nextStep !== null && (
                    <p className="text-body break-words text-fg">{item.nextStep}</p>
                  )}
                </div>
                {goTo(item)}
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-caption text-fg-subtle">
          Changed something on Facebook, such as the payment method? Press Refresh in{' '}
          <Link
            href={`/b/${businessId}/settings/connections` as Route}
            className="font-semibold text-brand hover:text-brand-hover"
          >
            Connected accounts
          </Link>{' '}
          first, then check again.
        </p>
      </Card>
      {canEdit && draft.status === 'draft' && (
        <SubmitCampaign
          businessId={businessId}
          draft={draft}
          canSubmit={canSubmit}
          needsApproval={needsApproval}
          busy={checking}
          onReread={onReread}
          onOpenSpendLimit={onOpenSpendLimit}
        />
      )}
    </>
  );
}
