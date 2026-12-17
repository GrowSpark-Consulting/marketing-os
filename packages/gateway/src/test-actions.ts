/**
 * The two actions registered this week (Week 1 plan day 6), to prove the gateway end to end:
 *
 * - `test.ai_generation`: the AI test (one short generation, packages/ai task `ai.test`). Not
 *   approval-class: it only drafts. Owner and Admin (`business.settings`, like POST …/ai/test).
 *   Its check admits the work first (AI allowance, heavy-task confirmation, rate limit).
 * - `test.broadcast`: a fake send to N people. Approval-class, `drafts.write`: an Editor's request
 *   waits for approval; it reaches people and changes something live (Autopilot limits).
 */
import type { Ai } from '@marketing-os/ai';
import { testAiGenerationInputSchema, testBroadcastInputSchema } from '@marketing-os/contracts';
import { aiTestJob } from '@marketing-os/queue';
import { createActionRegistry, defineAction, type ActionRegistry } from './actions.js';
import { testBroadcastJob } from './jobs/test-broadcast.js';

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

/** This week's registry: the AI test and the fake broadcast. */
export function defaultActionRegistry(ai: Pick<Ai, 'admit'>): ActionRegistry {
  return createActionRegistry([testAiGenerationAction(ai), testBroadcastAction]);
}
