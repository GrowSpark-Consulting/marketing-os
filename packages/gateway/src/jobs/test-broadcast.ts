/**
 * The fake broadcast (Week 1 plan day 6): an approval-class action that sends nothing. It proves the
 * gateway path end to end (an Editor's request → pending approval → approve → this job runs once)
 * until the real messaging module arrives. Its only effect is the activity entry
 * `test.broadcast.sent`.
 */
import { recordActivity } from '@marketing-os/core';
import { defineJob, jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';

export const testBroadcastJob = jobType({
  name: 'test.broadcast',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    recipients: z.int().min(1).max(100_000),
    approvalId: z.uuid().optional(),
  }),
});

export const testBroadcastHandler = defineJob(testBroadcastJob, async ({ payload, jobId }) => {
  await recordActivity('test.broadcast.sent', { type: 'job', id: jobId }, null, {
    recipients: payload.recipients,
    ...(payload.approvalId === undefined ? {} : { approvalId: payload.approvalId }),
  });
  return { sent: payload.recipients };
});
