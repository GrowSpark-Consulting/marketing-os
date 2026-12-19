/**
 * The fake contact message (Week 2 plan day 11): an approval-class action that messages contacts
 * and sends nothing. It proves the consent rule end to end until the real messaging modules arrive
 * (lead replies, broadcasts in week 7): the gateway keeps only the contacts who may be messaged, the
 * approve re-check keeps only those still allowed, and this job checks once more right before
 * "sending" (consent may be withdrawn while the job waits). Payload: IDs only (CLAUDE.md rule 8).
 */
import { consentChannelSchema } from '@marketing-os/contracts';
import { defineJob, jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';
import { contactConsent } from '../consent.js';

export const testContactMessageJob = jobType({
  name: 'test.contact_message',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    channel: consentChannelSchema,
    contactIds: z.array(z.uuid()).min(1).max(1000),
    approvalId: z.uuid().optional(),
  }),
});

export const testContactMessageHandler = defineJob(testContactMessageJob, async ({ payload }) => {
  const { allowed, excluded } = await contactConsent.filterEligible(
    payload.contactIds,
    payload.channel,
  );
  // A real sender sends to `allowed` only, here and nowhere else.
  return { sent: allowed.length, skipped: excluded.length };
});
