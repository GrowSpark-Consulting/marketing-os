/**
 * The pre-launch checklist of a campaign draft (Week 3 plan day 18; V1 plan 3.1 step 6; D28). Contract
 * first, for Developer B's review step. It comes with the draft (`checklist` on campaignDraftSchema), worked
 * out again on every read.
 *
 * Base: /api/v1/businesses/{businessId}
 * POST …/campaign-drafts/{draftId}/checklist   no body → campaignDraftSchema (drafts.write)
 *   "Check again": opens the landing page once more and returns the draft. The other items never need it.
 *
 * - `ready` is false while one item is `fail`. A `warning` is worth showing, and never stops anyone.
 * - `canSubmit` (day 19): the campaign can be submitted. Only a missing payment method may still fail then.
 * - Only items that apply are listed: `privacy_link` for an instant form, `landing_page` for a landing page,
 *   `video` instead of `images` for a video ad (day 22), `pixel` once the way of collecting leads is chosen.
 * - Show `reason` and, when it is not a pass, `nextStep`: both are plain English. `fixIn` says where: a step
 *   of the wizard, Connected Accounts, or the monthly spend limit (ad-spend.ts).
 * - What Facebook says about the ad account (status, payment method, Pixel) is from the last sync. After a
 *   change on Facebook: Refresh in Connected Accounts, then read the draft again.
 */
import { z } from 'zod';

export const CHECKLIST_ITEMS = [
  /** Steps 1 to 4 are filled in and break no rule. */
  'steps_complete',
  /** Connected, chosen in Connected Accounts, and allowed to run ads. */
  'ad_account',
  'payment_method',
  /** The monthly spend limit of the ad account is set (D27). */
  'spend_limit_set',
  /** With the ad account's other campaigns, within that limit. */
  'budget_within_limit',
  /** Day 20: a spending limit set in Meta itself, as a backstop. Only ever a warning. */
  'account_spending_limit',
  'special_ad_category',
  /** The Page the ad is shown as: the form's, or the default Page. */
  'facebook_page',
  /** Needed for a landing page (Meta counts leads with it); a warning for an instant form. */
  'pixel',
  /** Type, size and shape as Meta asks, and none refused by Facebook. */
  'images',
  /** Day 22, for a video ad: within Meta's limits, accepted by Facebook, and a thumbnail is chosen. */
  'video',
  /** The instant form links to a privacy policy. */
  'privacy_link',
  /** The page opens for everyone. */
  'landing_page',
  /** What the AI's policy check found: never more than a warning. */
  'ad_policy',
] as const;
export const checklistItemKeySchema = z.enum(CHECKLIST_ITEMS);
export type ChecklistItemKey = z.infer<typeof checklistItemKeySchema>;

export const CHECKLIST_STATUSES = ['pass', 'warning', 'fail'] as const;
export const checklistStatusSchema = z.enum(CHECKLIST_STATUSES);
export type ChecklistStatus = z.infer<typeof checklistStatusSchema>;

export const CHECKLIST_PLACES = [
  'campaign',
  'ad_set',
  'ad',
  'lead_collection',
  'connected_accounts',
  'spend_limit',
] as const;

export const checklistItemSchema = z.strictObject({
  key: checklistItemKeySchema,
  /** A few words, e.g. "Payment method". */
  label: z.string(),
  status: checklistStatusSchema,
  reason: z.string(),
  /** What to do; null when there is nothing to do. */
  nextStep: z.string().nullable(),
  /** Where to do it; null when there is nothing to do. */
  fixIn: z.enum(CHECKLIST_PLACES).nullable(),
});
export type ChecklistItem = z.infer<typeof checklistItemSchema>;

export const launchChecklistSchema = z.strictObject({
  /** No item is `fail`: the campaign can be submitted. */
  ready: z.boolean(),
  /**
   * Day 19: use this for the Submit button. As `ready`, but a missing payment method does not stop a submit
   * (campaigns.ts). Optional since day 19: always sent.
   */
  canSubmit: z.boolean().optional(),
  /** In the order of CHECKLIST_ITEMS, each at most once. */
  items: z.array(checklistItemSchema),
});
export type LaunchChecklist = z.infer<typeof launchChecklistSchema>;
