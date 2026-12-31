/**
 * The business settings around a new lead (Week 7; D44): how often a contact gets an instant reply, when the team is
 * reminded, and whether that reminder waits for the opening hours. Contract: shared/lead-replies.ts. Owners and Admins
 * change them; every change is logged.
 */
import {
  LEAD_FOLLOW_UP_HOURS,
  LEAD_REPLY_RETURNING_HOURS,
  leadFollowUpReminderSchema,
  leadQuietHoursSchema,
  leadReplyReturningSchema,
  type LeadResponseSettings,
  type UpdateLeadResponseSettingsRequest,
} from '@marketing-os/contracts';
import { ForbiddenError, getContext, recordActivity, type ActivityValue } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import {
  LEAD_FOLLOW_UP_SETTING,
  LEAD_QUIET_HOURS_SETTING,
  LEAD_REPLY_RETURNING_SETTING,
  readSetting,
} from './settings.js';

type Reader = Pick<TenantTransaction, 'businessSetting'>;

/** Missing or unreadable: the default of each. */
export async function readLeadResponseSettings(
  db: Reader = getContext().db,
): Promise<LeadResponseSettings> {
  const returning = await readSetting(LEAD_REPLY_RETURNING_SETTING, leadReplyReturningSchema, db);
  const reminder = await readSetting(LEAD_FOLLOW_UP_SETTING, leadFollowUpReminderSchema, db);
  const quiet = await readSetting(LEAD_QUIET_HOURS_SETTING, leadQuietHoursSchema, db);
  return {
    replyAgainAfterHours: returning?.hours ?? LEAD_REPLY_RETURNING_HOURS,
    remindAfterHours: reminder === undefined ? LEAD_FOLLOW_UP_HOURS : reminder.hours,
    quietHours: quiet?.enabled ?? true,
  };
}

export async function updateLeadResponseSettings(
  input: UpdateLeadResponseSettingsRequest,
): Promise<LeadResponseSettings> {
  const ctx = getContext();
  if (ctx.actorType !== 'user') {
    throw new ForbiddenError('Only an Owner or an Admin changes this.', {
      details: { reason: 'role_not_allowed' },
    });
  }
  const businessId = ctx.requireBusinessId();
  return ctx.db.$transaction(async (tx) => {
    // Locks the business: what the log says changed is what changed.
    await tx.business.updateMany({ data: { updatedAt: new Date() } });
    const before = await readLeadResponseSettings(tx);
    const save = async (key: string, value: object) => {
      await tx.businessSetting.upsert({
        where: { businessId_key: { businessId, key } },
        create: { businessId, key, value },
        update: { value },
      });
    };
    if (input.replyAgainAfterHours !== undefined) {
      await save(LEAD_REPLY_RETURNING_SETTING, { hours: input.replyAgainAfterHours });
    }
    if (input.remindAfterHours !== undefined) {
      await save(LEAD_FOLLOW_UP_SETTING, { hours: input.remindAfterHours });
    }
    if (input.quietHours !== undefined) {
      await save(LEAD_QUIET_HOURS_SETTING, { enabled: input.quietHours });
    }
    const after = await readLeadResponseSettings(tx);
    const changes: Record<string, ActivityValue> = {};
    for (const field of Object.keys(after) as (keyof LeadResponseSettings)[]) {
      if (before[field] !== after[field]) {
        changes[field] = { from: before[field], to: after[field] };
      }
    }
    if (Object.keys(changes).length > 0) {
      await recordActivity(
        'contacts.lead_response_changed',
        { type: 'business', id: businessId },
        null,
        { changes },
        tx,
      );
    }
    return after;
  });
}
