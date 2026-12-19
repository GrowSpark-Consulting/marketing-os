/**
 * The two actions registered this week (Week 1 plan day 6), to prove the gateway end to end:
 *
 * - `test.ai_generation`: the AI test (one short generation, packages/ai task `ai.test`). Not
 *   approval-class: it only drafts. Owner and Admin (`business.settings`, like POST …/ai/test).
 *   Its check admits the work first (AI allowance, heavy-task confirmation, rate limit).
 * - `test.broadcast`: a fake send to N people. Approval-class, `drafts.write`: an Editor's request
 *   waits for approval; it reaches people and changes something live (Autopilot limits).
 * - `test.contact_message` (day 11): a fake message to contacts on one channel. Approval-class,
 *   `drafts.write`. It declares its recipients, so the gateway keeps only the contacts who may be
 *   messaged (consent.ts). Not callable over HTTP: it is for tests until the real senders arrive.
 */
import type { Ai } from '@marketing-os/ai';
import {
  consentChannelSchema,
  testAiGenerationInputSchema,
  testBroadcastInputSchema,
} from '@marketing-os/contracts';
import { aiTestJob } from '@marketing-os/queue';
import { z } from 'zod';
import { createActionRegistry, defineAction, type ActionRegistry } from './actions.js';
import { testBroadcastJob } from './jobs/test-broadcast.js';
import { testContactMessageJob } from './jobs/test-contact-message.js';

export const AI_TEST_TASK = 'ai.test';

export function testAiGenerationAction(ai: Pick<Ai, 'admit'>) {
  return defineAction({
    type: 'test.ai_generation',
    permission: 'business.settings',
    needsApproval: false,
    input: testAiGenerationInputSchema,
    job: aiTestJob,
    toJobPayload: (_input, base) => ({
      businessId: base.businessId,
      correlationId: base.correlationId,
      ...(base.userId === undefined ? {} : { userId: base.userId }),
    }),
    describe: () => ({
      title: 'AI test',
      summary: 'One short AI generation to check that AI works for this business.',
      details: [],
    }),
    check: async (input) => {
      await ai.admit({ task: AI_TEST_TASK, confirmed: input.confirmed === true });
    },
  });
}

export const testBroadcastAction = defineAction({
  type: 'test.broadcast',
  permission: 'drafts.write',
  needsApproval: true,
  input: testBroadcastInputSchema,
  job: testBroadcastJob,
  toJobPayload: (input, base) => ({ ...base, recipients: input.recipients }),
  describe: (input) => ({
    title: `Test broadcast to ${String(input.recipients)} people`,
    summary: 'A fake broadcast that sends nothing. It tests the approvals flow.',
    details: [{ label: 'Recipients', value: String(input.recipients) }],
  }),
  limits: (input) => ({ peopleReached: input.recipients, changesLive: true }),
});

export const testContactMessageAction = defineAction({
  type: 'test.contact_message',
  permission: 'drafts.write',
  needsApproval: true,
  input: z.strictObject({
    channel: consentChannelSchema,
    contactIds: z.array(z.uuid()).min(1).max(1000),
  }),
  job: testContactMessageJob,
  toJobPayload: (input, base) => ({
    ...base,
    channel: input.channel,
    contactIds: input.contactIds,
  }),
  describe: (input) => ({
    title: `Test message to ${String(input.contactIds.length)} contacts`,
    summary: 'A fake message that sends nothing. It tests the consent rule.',
    details: [{ label: 'Channel', value: input.channel }],
  }),
  limits: (input) => ({ peopleReached: input.contactIds.length, changesLive: true }),
  recipients: {
    channel: (input) => input.channel,
    contactIds: (input) => input.contactIds,
    withContactIds: (input, contactIds) => ({ ...input, contactIds }),
  },
});

/** This week's registry: the AI test and the fake broadcast. */
export function defaultActionRegistry(ai: Pick<Ai, 'admit'>): ActionRegistry {
  return createActionRegistry([testAiGenerationAction(ai), testBroadcastAction]);
}
