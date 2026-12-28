/**
 * How a submitted campaign is shown (contracts shared/campaigns.ts; D29, D30). What it is doing and why it
 * stopped are the server's own words (`statusText`, `problem`); here are only short labels, and what a
 * person can expect next.
 */
import {
  CAMPAIGN_STATUSES,
  type Campaign,
  type CampaignChangeKind,
  type CampaignDeliveryStatus,
  type CampaignOutsideField,
  type CampaignPublishStep,
  type CampaignStatus,
  type CampaignSummary,
} from '@marketing-os/contracts';
import type { BadgeTone } from '@/components/ui/badge';
import { formatMoney } from '@/lib/format';

export const CAMPAIGN_BADGES: Readonly<Record<CampaignStatus, { label: string; tone: BadgeTone }>> =
  {
    waiting_for_approval: { label: 'Waiting for approval', tone: 'warning' },
    publishing: { label: 'Publishing', tone: 'brand' },
    waiting_for_images: { label: 'Sending images', tone: 'brand' },
    publishing_off: { label: 'Publishing is off', tone: 'warning' },
    failed: { label: 'Stopped', tone: 'danger' },
    needs_payment_method: { label: 'Needs a payment method', tone: 'warning' },
    blocked: { label: 'Not switched on', tone: 'warning' },
    scheduled: { label: 'Scheduled', tone: 'brand' },
    active: { label: 'Switched on', tone: 'success' },
    paused: { label: 'Paused', tone: 'neutral' },
    ended: { label: 'Ended', tone: 'neutral' },
    deleting: { label: 'Being deleted', tone: 'neutral' },
    deleted: { label: 'Deleted', tone: 'neutral' },
    not_approved: { label: 'Not approved', tone: 'danger' },
  };

export const STATUS_OPTIONS: readonly { value: '' | CampaignStatus; label: string }[] = [
  { value: '', label: 'All statuses' },
  ...CAMPAIGN_STATUSES.map((value) => ({ value, label: CAMPAIGN_BADGES[value].label })),
];

/** A choice from the status filter; undefined for all. */
export const toCampaignStatus = (value: string): CampaignStatus | undefined =>
  CAMPAIGN_STATUSES.find((status) => status === value);

/** What a person can expect, or do, next. The status itself is `statusText`. */
export const WHAT_NEXT: Readonly<Record<CampaignStatus, string>> = {
  waiting_for_approval:
    'An Owner or Admin decides in the Approvals inbox. Nothing is on Facebook yet, and nothing is spent.',
  publishing:
    'You can leave this page: it goes on by itself. Nobody sees the ad before the last step is done.',
  waiting_for_images: 'You can leave this page: it goes on by itself once Facebook has the images.',
  publishing_off:
    'Campaigns from this workspace do not go to Facebook at the moment. Your campaign is kept, and nothing is spent.',
  // Whether everything is paused is the server's to say (`statusText`, `problem`).
  failed: 'It does not go on by itself.',
  needs_payment_method:
    'Facebook bills your ad account directly, so it needs a payment method there before the ad can run.',
  blocked: 'It does not go on by itself.',
  scheduled: 'It stays paused on Facebook until it starts.',
  active: 'Being switched on does not always mean that people see the ad yet.',
  paused: 'It stays paused until someone switches it on again.',
  ended: 'It does not run any more.',
  deleting: 'This usually takes a few seconds.',
  deleted: 'You can change the draft and submit it again. That makes a new campaign.',
  not_approved: 'You can change the draft and submit it again.',
};

/** The draft can be changed again: the only way on is through it. */
export const isDraftOpenAgain = (status: CampaignStatus): boolean =>
  status === 'deleted' || status === 'not_approved';

/** Switched on once: its publishing steps are history. */
const hasRun = (status: CampaignStatus): boolean => status === 'paused' || status === 'ended';

/** While these last, the steps say how far it is. */
export const showsProgress = ({ status, progress }: Campaign): boolean =>
  status === 'publishing' ||
  status === 'waiting_for_images' ||
  (!isDraftOpenAgain(status) &&
    !hasRun(status) &&
    progress.some((step) => step.status !== 'waiting'));

export const PUBLISH_STEP_LABELS: Readonly<Record<CampaignPublishStep, string>> = {
  images: 'Send the images',
  campaign: 'Create the campaign, paused',
  ad_set: 'Create the audience and budget',
  creative: 'Create the look of the ad',
  ad: 'Create the ad',
  activate: 'Last checks, then switch it on',
};

export const DELIVERY_TEXT: Readonly<Record<CampaignDeliveryStatus, string>> = {
  in_review: 'Facebook is reviewing the ad. This usually takes less than a day.',
  running: 'Facebook is showing the ad.',
  rejected: 'Facebook rejected the ad, so nobody sees it. Open Ads Manager to read why.',
  paused: 'The ad is paused on Facebook.',
  payment_needed: 'Facebook waits for a payment before it shows the ad.',
  with_issues: 'Facebook reports a problem with the ad. Open Ads Manager to read more.',
  deleted: 'The ad was deleted on Facebook.',
  unknown: 'Facebook did not say yet what it does with the ad.',
};

/** The same in a table. */
export const DELIVERY_LABELS: Readonly<Record<CampaignDeliveryStatus, string>> = {
  in_review: 'In review',
  running: 'Running',
  rejected: 'Rejected',
  paused: 'Paused',
  payment_needed: 'Waits for a payment',
  with_issues: 'Has a problem',
  deleted: 'Deleted',
  unknown: 'Not known yet',
};

/** A change that is on its way. Never as if it were done: Facebook has not said yes yet. */
export const CHANGING: Readonly<Record<CampaignChangeKind, string>> = {
  pause: 'Pausing…',
  resume: 'Switching on…',
  budget: 'Changing the budget…',
};
export const CHANGE_FAILED: Readonly<Record<CampaignChangeKind, string>> = {
  pause: 'Not paused: this campaign may still be spending money.',
  resume: 'The campaign was not switched on again.',
  budget: 'The budget was not changed.',
};
export const CHANGE_WAITS: Readonly<Record<CampaignChangeKind, string>> = {
  pause: 'Pausing it waits for approval.',
  resume: 'Switching it on again waits for approval.',
  budget: 'The new budget waits for approval. Until then the budget stays as it is.',
};
export const OUTSIDE_FIELDS: Readonly<Record<CampaignOutsideField, string>> = {
  name: 'name',
  status: 'on or off',
  budget: 'budget',
  end_date: 'end date',
};

/** Whether anything is, or may be, on Facebook. */
export const isOnFacebook = ({ meta }: Pick<Campaign, 'meta'>): boolean =>
  Object.values(meta).some((id) => id !== null);

export function budgetText(
  { budget, budgetType }: Pick<CampaignSummary, 'budget' | 'budgetType'>,
  locale: string,
): string {
  return `${formatMoney(budget, locale)} ${budgetType === 'daily' ? 'a day' : 'in total'}`;
}
