/**
 * "Delete my data" for one contact (Week 2 plan day 11; CLAUDE.md rule 19; D19): the action
 * `contacts.erase` and its job.
 *
 * - Owner only, with a recent sign-in (the route declares both; the AI may never request a
 *   `business.owner` action). Not approval-class: the Owner's request is the decision.
 * - In the transaction that queues the job, the contact is hidden at once (`erase_requested_at` and
 *   `deleted_at` set): it is 404 everywhere and can no longer be restored. A contact already being
 *   erased is 404 (the row is matched only while no erase was requested).
 * - The job (apps/worker, through the maintenance store) removes the contact, its tags, duplicate
 *   flags, consent proof, timeline and the idempotency records that hold its IDs, and logs
 *   `contact.erased` with counts only. The activity log keeps IDs only, never personal data.
 */
import { NotFoundError, recordActivity } from '@marketing-os/core';
import { jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';
import { defineAction } from './actions.js';

export const contactEraseJob = jobType({
  name: 'contacts.erase',
  queue: 'default',
  actor: 'system',
  whileLocked: true,
  schema: jobPayloadBaseSchema.extend({ contactId: z.uuid() }),
});

export const contactEraseAction = defineAction({
  type: 'contacts.erase',
  permission: 'business.owner',
  needsApproval: false,
  input: z.strictObject({ contactId: z.uuid() }),
  job: contactEraseJob,
  toJobPayload: (input, base) => ({
    businessId: base.businessId,
    correlationId: base.correlationId,
    ...(base.userId === undefined ? {} : { userId: base.userId }),
    contactId: input.contactId,
  }),
  describe: () => ({
    title: 'Delete a contact’s data',
    summary: 'Permanently removes one contact, its timeline and its consent records.',
    details: [],
  }),
  inTransaction: async (tx, input, jobId) => {
    const now = new Date();
    const hidden = await tx.contact.updateMany({
      where: { id: input.contactId, eraseRequestedAt: null },
      data: { eraseRequestedAt: now, deletedAt: now },
    });
    // Unknown, another business's, or already being erased: nothing is queued (rolled back).
    if (hidden.count === 0) throw new NotFoundError();
    await recordActivity(
      'contact.erase_requested',
      { type: 'contact', id: input.contactId },
      null,
      { jobId },
      tx,
    );
  },
});
