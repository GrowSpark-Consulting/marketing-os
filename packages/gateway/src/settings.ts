/**
 * Business settings the gateway reads (CLAUDE.md rules 6 and 7: settings are data, in the database).
 * A missing or malformed value means "not set": the safe default applies.
 *
 * - `gateway.autopilot_limits`: what Autopilot may do without approval. Not set → Autopilot behaves
 *   like Assist (every approval-class action needs approval).
 *     { maxSpend?: { amountMinor, currency }, maxPeopleReached?: int, allowLiveChanges?: boolean }
 * - `gateway.approval_limits` (week 6, D39): { budgetChangePerDay: money | null }: a live budget raised by more than this in a
 *   day needs approval. Missing or unreadable → ₹2,000.
 * - `approvals.material_changes` (week 6, D40): after which changes an item of an approved plan needs its own approval.
 * - `approvals.expiry_hours`: how long approvals wait, 1–720 hours, overriding each action's default.
 * - `ads.monthly_spend_cap:<ad account ID>`: { amountMinor, currency, setAt, setByUserId }, the most all
 *   campaigns of that ad account may plan to spend in a calendar month, in its currency (D27). Not set →
 *   the gateway refuses to publish; drafts warn.
 * - `ads.daily_budget_change_limit_percent`: a live budget raised by more than this in a day needs
 *   approval (default 20), also when the amount above allows it. `ads.assist_changes_need_approval`: in Assist mode every change the AI
 *   proposes to a live ad needs approval (default true). Missing or unreadable → the default (D27).
 * - `ads.monthly_limit_alerts` (day 20, D30): { notifyPercents: [80, 90], pausePercent: 100 }, of the monthly
 *   limit and by what was really spent: Owners are told at each of the first, and at the second the system
 *   pauses the ad account's campaigns. Missing or unreadable → these numbers.
 * - `ads.fatigue_warning` (day 21, D31): { frequencyAbove: 3, ctrDropPercent: 20 }: the dashboard warns when one
 *   person saw the ads more often than this in 7 days and the click rate fell by at least this much against
 *   the 7 days before. Missing or unreadable → these numbers.
 * - `ads.no_leads_alert` (day 23, D30): { hours: 24 }: Owners and Admins are told when a Page with leads turned on
 *   and a running lead campaign got no lead for this long. Missing or unreadable → 24.
 * - `lead_reply.returning_contact` (week 7, D44): { hours: 24 }: at most one instant reply per contact in this time.
 * - `lead_reply.follow_up_reminder` (week 7, D44): { hours: 2 | null }: the team is reminded once when a new lead is still New
 *   after this time; null: never.
 * - `lead_reply.quiet_hours` (week 8, D44): { enabled: true }: that reminder waits for the next opening time. All three:
 *   missing or unreadable → these values; changed in lead-response-settings.ts.
 * - `notifications.email_alerts` (jobs/email-alert.ts): false turns the approval emails off.
 */
import {
  autonomyLimitsSchema,
  planItemChangeSchema,
  type PlanItemChange,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { z } from 'zod';

export const AUTOPILOT_LIMITS_SETTING = 'gateway.autopilot_limits';
export const APPROVAL_EXPIRY_SETTING = 'approvals.expiry_hours';
export const AD_BUDGET_CHANGE_SETTING = 'ads.daily_budget_change_limit_percent';
export const AD_ASSIST_APPROVAL_SETTING = 'ads.assist_changes_need_approval';
export const MONTHLY_LIMIT_ALERTS_SETTING = 'ads.monthly_limit_alerts';
/** Above 100 the limit would be no limit. */
const percent = z.number().positive().max(100);
export const monthlyLimitAlertsSchema = z.object({
  notifyPercents: z.array(percent).max(10),
  pausePercent: percent,
});
export type MonthlyLimitAlerts = z.infer<typeof monthlyLimitAlertsSchema>;
export const DEFAULT_MONTHLY_LIMIT_ALERTS: MonthlyLimitAlerts = {
  notifyPercents: [80, 90],
  pausePercent: 100,
};
export const FATIGUE_WARNING_SETTING = 'ads.fatigue_warning';
export const fatigueWarningSchema = z.object({
  frequencyAbove: z.number().positive(),
  ctrDropPercent: z.number().positive().max(100),
});
export const DEFAULT_FATIGUE_WARNING: z.infer<typeof fatigueWarningSchema> = {
  frequencyAbove: 3,
  ctrDropPercent: 20,
};
export const NO_LEADS_ALERT_SETTING = 'ads.no_leads_alert';
export const noLeadsAlertSchema = z.object({ hours: z.int().min(1).max(720) });
export const DEFAULT_NO_LEADS_ALERT: z.infer<typeof noLeadsAlertSchema> = { hours: 24 };
export const LEAD_REPLY_RETURNING_SETTING = 'lead_reply.returning_contact';
export const LEAD_FOLLOW_UP_SETTING = 'lead_reply.follow_up_reminder';
export const LEAD_QUIET_HOURS_SETTING = 'lead_reply.quiet_hours';
/** One row per ad account, by Meta's ID: the limit outlives a disconnect (D27). */
export const monthlySpendLimitSetting = (adAccountExternalId: string) =>
  `ads.monthly_spend_cap:${adAccountExternalId}`;

export const autopilotLimitsSchema = z.object({
  maxSpend: z
    .object({ amountMinor: z.int().min(0), currency: z.string().regex(/^[A-Z]{3}$/) })
    .optional(),
  maxPeopleReached: z.int().min(0).optional(),
  allowLiveChanges: z.boolean().optional(),
});
export type AutopilotLimits = z.infer<typeof autopilotLimitsSchema>;

export const APPROVAL_LIMITS_SETTING = 'gateway.approval_limits';
export const approvalLimitsSchema = z.object({
  budgetChangePerDay: autonomyLimitsSchema.shape.budgetChangePerDay,
});
export type ApprovalLimits = z.infer<typeof approvalLimitsSchema>;
export const DEFAULT_APPROVAL_LIMITS: ApprovalLimits = {
  budgetChangePerDay: { amountMinor: 200_000, currency: 'INR' },
};
export const readApprovalLimits = async (
  db?: Pick<TenantTransaction, 'businessSetting'>,
): Promise<ApprovalLimits> =>
  (await readSetting(APPROVAL_LIMITS_SETTING, approvalLimitsSchema, db)) ?? DEFAULT_APPROVAL_LIMITS;

/** D27's default, for a missing or unreadable setting. */
export const DEFAULT_BUDGET_CHANGE_PERCENT = 20;
export const readBudgetChangePercent = async (
  db?: Pick<TenantTransaction, 'businessSetting'>,
): Promise<number> =>
  (await readSetting(
    AD_BUDGET_CHANGE_SETTING,
    autonomyLimitsSchema.shape.budgetChangePercentPerDay,
    db,
  )) ?? DEFAULT_BUDGET_CHANGE_PERCENT;

export const MATERIAL_CHANGES_SETTING = 'approvals.material_changes';
export const materialChangesSchema = z.array(planItemChangeSchema);
/** A corrected typo or another hour of the same plan is the same post; anything a customer would notice is not. */
export const DEFAULT_MATERIAL_CHANGES: PlanItemChange[] = [
  'text_rewritten',
  'ai_regenerated',
  'media_replaced',
  'link_changed',
  'offer_changed',
  'channel_changed',
];

export const readMaterialChanges = async (
  db?: Pick<TenantTransaction, 'businessSetting'>,
): Promise<PlanItemChange[]> =>
  (await readSetting(MATERIAL_CHANGES_SETTING, materialChangesSchema, db)) ??
  DEFAULT_MATERIAL_CHANGES;

export const approvalExpiryHoursSchema = z.int().min(1).max(720);

/**
 * One business setting of the current business, parsed; undefined when missing or invalid. `db`: the
 * transaction to read in, when it matters.
 */
export async function readSetting<S extends z.ZodType>(
  key: string,
  schema: S,
  db: Pick<TenantTransaction, 'businessSetting'> = getContext().db,
): Promise<z.output<S> | undefined> {
  const row = await db.businessSetting.findFirst({
    where: { key },
    select: { value: true },
  });
  if (row === null) return undefined;
  const parsed = schema.safeParse(row.value);
  return parsed.success ? parsed.data : undefined;
}
