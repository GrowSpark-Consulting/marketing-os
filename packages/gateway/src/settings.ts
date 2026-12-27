/**
 * Business settings the gateway reads (CLAUDE.md rules 6 and 7: settings are data, in the database).
 * A missing or malformed value means "not set": the safe default applies.
 *
 * - `gateway.autopilot_limits`: what Autopilot may do without approval. Not set → Autopilot behaves
 *   like Assist (every approval-class action needs approval).
 *     { maxSpend?: { amountMinor, currency }, maxPeopleReached?: int, allowLiveChanges?: boolean }
 * - `approvals.expiry_hours`: how long approvals wait, 1–720 hours, overriding each action's default.
 * - `ads.monthly_spend_cap`: { amountMinor, currency }, the most to spend on ads in a calendar month (D27).
 *   Not set → nothing can be published (day 19); drafts warn.
 * - `notifications.email_alerts` (jobs/email-alert.ts): false turns the approval emails off.
 */
import { getContext } from '@marketing-os/core';
import { z } from 'zod';

export const AUTOPILOT_LIMITS_SETTING = 'gateway.autopilot_limits';
export const APPROVAL_EXPIRY_SETTING = 'approvals.expiry_hours';
export const MONTHLY_SPEND_CAP_SETTING = 'ads.monthly_spend_cap';

export const autopilotLimitsSchema = z.object({
  maxSpend: z
    .object({ amountMinor: z.int().min(0), currency: z.string().regex(/^[A-Z]{3}$/) })
    .optional(),
  maxPeopleReached: z.int().min(0).optional(),
  allowLiveChanges: z.boolean().optional(),
});
export type AutopilotLimits = z.infer<typeof autopilotLimitsSchema>;

export const approvalExpiryHoursSchema = z.int().min(1).max(720);

/** One business setting of the current business, parsed; undefined when missing or invalid. */
export async function readSetting<S extends z.ZodType>(
  key: string,
  schema: S,
): Promise<z.output<S> | undefined> {
  const row = await getContext().db.businessSetting.findFirst({
    where: { key },
    select: { value: true },
  });
  if (row === null) return undefined;
  const parsed = schema.safeParse(row.value);
  return parsed.success ? parsed.data : undefined;
}
