/**
 * "Call them": the team's reminders for a new lead (V1 plan 3.1; Week 7; D44).
 *
 * - `leadAlertConsumer` takes `lead.received` (D43), apart from the instant reply: the team hears of a lead also when no
 *   message could be sent. It writes `lead.new` and plans the follow-up.
 * - `lead.follow_up_reminder`, a hidden task: when the lead is still New after the business's hours (default 2), the team is
 *   reminded, once. Changing the lead's status is what stops it.
 *
 * `lead.new` may be there already, written with the lead: Meta leads (meta/leads.ts) and, in the website module, forms. All
 * of them use the dedupe key of `leadAlertKey`, so each member gets one.
 *
 * Titles and texts hold no personal data (CLAUDE.md: notifications are not the contact).
 */
import {
  LEAD_FOLLOW_UP_HOURS,
  leadFollowUpReminderSchema,
  leadReceivedEventSchema,
  type LeadReceivedEvent,
  type Role,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import {
  defineEventConsumer,
  defineJob,
  jobPayloadBaseSchema,
  jobType,
  scheduleTask,
} from '@marketing-os/queue';
import { z } from 'zod';
import { APPROVER_ROLES, notifyRoles } from './notifications.js';
import { LEAD_FOLLOW_UP_SETTING, readSetting } from './settings.js';

/** Who is asked to call. Later: the member the lead is assigned to. */
const CALLERS: readonly Role[] = APPROVER_ROLES;

/** One `lead.new` per lead and member. A website lead goes by the website module's submission. */
export const leadAlertKey = ({ data }: LeadReceivedEvent): string =>
  `lead.new:${data.website?.submissionId ?? data.leadId}`;

export const leadFollowUpJob = jobType({
  name: 'lead.follow_up_reminder',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ leadId: z.uuid(), contactId: z.uuid() }),
});

const SOURCE = { meta_lead_ad: 'Facebook', website_form: 'your website' } as const;

/** Not deleted, and nobody asked to erase it. */
const contactOf = (contactId: string) =>
  getContext().db.contact.findFirst({
    where: { id: contactId, deletedAt: null, eraseRequestedAt: null },
    select: { leadStatus: true },
  });

export const leadAlertConsumer = defineEventConsumer<LeadReceivedEvent>({
  name: 'lead_alert',
  type: 'lead.received',
  versions: { 1: leadReceivedEventSchema },
  async handle({ event, ctx }) {
    const { leadId, contactId, contactOutcome } = event.data;
    const contact = await contactOf(contactId);
    if (contact === null) return;
    const hours = (await readSetting(LEAD_FOLLOW_UP_SETTING, leadFollowUpReminderSchema)) ?? {
      hours: LEAD_FOLLOW_UP_HOURS,
    };
    const from = SOURCE[event.source];
    await ctx.db.$transaction(async (tx) => {
      await notifyRoles(
        CALLERS,
        {
          type: 'lead.new',
          title: contactOutcome === 'created' ? `New lead from ${from}` : 'Someone enquired again',
          body: `A lead came in from ${from}. Call them while they remember you.`,
          path: `/contacts/${contactId}`,
          entity: { type: 'contact', id: contactId },
          dedupeKey: leadAlertKey(event),
        },
        tx,
      );
      if (hours.hours === null || contact.leadStatus !== 'new') return;
      await scheduleTask(
        tx,
        leadFollowUpJob,
        {
          businessId: ctx.requireBusinessId(),
          correlationId: ctx.correlationId,
          leadId,
          contactId,
        },
        {
          runAt: new Date(new Date(event.occurredAt).getTime() + hours.hours * 60 * 60 * 1000),
          module: 'contacts',
          title: 'Remind the team to call a new lead',
          hidden: true,
        },
      );
    });
  },
});

export function leadFollowUpHandler() {
  return defineJob(leadFollowUpJob, async ({ payload }) => {
    const { leadId, contactId } = payload;
    if ((await contactOf(contactId))?.leadStatus !== 'new') return { reminded: false };
    // The key makes it once per lead, also when the task was planned twice (a consumer may run again, D43).
    const written = await notifyRoles(CALLERS, {
      type: 'lead.call_reminder',
      title: 'A new lead is still waiting',
      body: 'Nobody has marked this lead as contacted yet. Call them, then change their status.',
      path: `/contacts/${contactId}`,
      entity: { type: 'contact', id: contactId },
      dedupeKey: `lead.call_reminder:${leadId}`,
    });
    return { reminded: written > 0 };
  });
}
