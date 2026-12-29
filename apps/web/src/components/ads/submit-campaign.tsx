'use client';

import type { CampaignDraft, ChecklistItem } from '@marketing-os/contracts';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { TextAreaField } from '@/components/ui/text-area-field';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import {
  ApiRequestError,
  campaignConflictReason,
  describeError,
  failedChecklistItems,
} from '@/lib/api/errors';
import { useContentKey, useEndpoints } from '@/lib/api/hooks';

/** The contract's own limit for the note. */
const REASON_MAX = 1000;

type Refusal = {
  message: string;
  items: readonly ChecklistItem[];
  /** The spend limit is missing or too low. */
  overLimit: boolean;
  /** The request may have arrived all the same. */
  unsure: boolean;
};

function toRefusal(error: unknown): Refusal {
  const reason = campaignConflictReason(error);
  return {
    // The API writes these for the user, with the amounts and the month.
    message:
      reason !== undefined && error instanceof ApiRequestError
        ? error.message
        : describeError(error),
    items: failedChecklistItems(error),
    overLimit:
      reason === 'monthly_spend_limit_exceeded' || reason === 'monthly_spend_limit_not_set',
    unsure:
      error instanceof ApiRequestError &&
      ['NETWORK_ERROR', 'INVALID_RESPONSE'].includes(error.code),
  };
}

/** Nothing was sent, and the draft on the screen is the newest one now. */
const notSent = (message: string): Refusal => ({
  message,
  items: [],
  overLimit: false,
  unsure: false,
});

export type SubmitCampaignProps = {
  businessId: string;
  draft: CampaignDraft;
  /** The server's word (`checklist.canSubmit`), not `ready`. */
  canSubmit: boolean;
  needsApproval: boolean;
  /** The checklist is being read again. */
  busy: boolean;
  /** Reads the draft again. */
  onReread: () => Promise<CampaignDraft>;
  onOpenSpendLimit: () => void;
};

/** Submits the draft once and leads to the campaign. Only the server's answer counts as submitted. */
export function SubmitCampaign({
  businessId,
  draft,
  canSubmit,
  needsApproval,
  busy,
  onReread,
  onOpenSpendLimit,
}: SubmitCampaignProps) {
  const api = useEndpoints(createCampaignsEndpoints);
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  /** Holds before the button is drawn disabled: a double click submits once. */
  const inFlight = useRef(false);
  // The same key until the draft or the note changes: sent again after a lost answer, it is one submit.
  const keyFor = useContentKey();

  const openCampaign = (campaignId: string) => {
    router.push(`/b/${businessId}/ads/campaigns/${campaignId}` as Route);
  };
  /**
   * Someone who submits may be approving: only what they have seen on this screen. Its version, as the
   * server counts it; null when nothing may be sent.
   */
  const versionAsSeen = async (): Promise<number | null> => {
    let now: CampaignDraft;
    try {
      now = await onReread();
    } catch (error) {
      setRefusal({ ...toRefusal(error), unsure: false });
      return null;
    }
    if (now.status === 'submitted' && typeof now.campaignId === 'string') {
      openCampaign(now.campaignId);
      return null;
    }
    // Always sent by the server, though its type does not promise it. Never guessed here.
    if (draft.version === undefined || now.version === undefined) {
      setRefusal(
        notSent(
          'We could not check which version of the campaign this is, so nothing was submitted. Try again, or reload the page.',
        ),
      );
      return null;
    }
    if (now.version === draft.version) return draft.version;
    setRefusal(
      notSent(
        'This campaign was changed a moment ago, and nothing was submitted. You see the new version now: check it, then submit again.',
      ),
    );
    return null;
  };
  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setRefusal(null);
    const version = await versionAsSeen();
    if (version === null) {
      inFlight.current = false;
      setSending(false);
      return;
    }
    const note = reason.trim();
    const body = {
      ...(needsApproval && note !== '' ? { reason: note } : {}),
      // The one on this screen: the server refuses it when the draft was changed since.
      version,
    };
    try {
      const campaign = await api.submitDraft(businessId, draft.id, body, keyFor([draft.id, body]));
      // Stays "submitting" until the next page is there.
      openCampaign(campaign.id);
    } catch (error) {
      setRefusal(toRefusal(error));
      // It may be submitted all the same (by someone else, or the answer got lost), or the checklist is
      // different now.
      const now = await onReread().catch(() => null);
      if (now?.status === 'submitted' && typeof now.campaignId === 'string') {
        openCampaign(now.campaignId);
        return;
      }
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title={needsApproval ? 'Send for approval' : 'Submit'}
        description={
          needsApproval
            ? 'An Owner or Admin approves it before anything goes to Facebook. You cannot change the campaign while it waits.'
            : 'You approve it by submitting it. It is then created on Facebook, paused, and switched on as the last step.'
        }
      />
      <div className="flex flex-col gap-3">
        {needsApproval && (
          <TextAreaField
            label="Note for the approver (optional)"
            value={reason}
            maxLength={REASON_MAX}
            disabled={sending}
            onChange={(event) => {
              setReason(event.target.value);
            }}
          />
        )}
        {refusal !== null && (
          <div role="alert" className="text-body text-danger-fg">
            <p>{refusal.message}</p>
            {refusal.unsure && (
              <p>We do not know if it was submitted. Submit again: it is never submitted twice.</p>
            )}
            {refusal.items.length > 0 && (
              <ul className="mt-2 flex list-disc flex-col gap-1 ps-5">
                {refusal.items.map(({ key, label, reason: why, nextStep }) => (
                  <li key={key}>
                    <span className="font-semibold">{label}:</span> {why} {nextStep}
                  </li>
                ))}
              </ul>
            )}
            {refusal.overLimit && (
              <Button size="sm" className="mt-2" onClick={onOpenSpendLimit}>
                Open the spend limit
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p id="submit-note" role="status" className="text-body text-fg-subtle">
            {sending
              ? 'Checking everything once more, your landing page included. This can take about 10 seconds…'
              : !canSubmit && 'Fix what is marked “Must be fixed” first.'}
          </p>
          <Button
            variant="primary"
            disabled={!canSubmit || sending || busy}
            aria-busy={sending || undefined}
            aria-describedby="submit-note"
            onClick={() => void submit()}
          >
            {sending ? 'Submitting…' : needsApproval ? 'Send for approval' : 'Submit'}
          </Button>
        </div>
      </div>
    </Card>
  );
}
