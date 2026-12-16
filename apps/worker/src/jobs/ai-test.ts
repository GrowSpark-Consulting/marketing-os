/**
 * Handler of the AI test job (packages/queue jobs/ai-test.ts): one short generation, metered like
 * every AI call. The prompt is fixed here and holds no customer data.
 */
import type { Ai } from '@marketing-os/ai';
import { aiTestJob, defineJob, type AiTestResult } from '@marketing-os/queue';

export const AI_TEST_PROMPT =
  'Write one short, friendly sentence (under 20 words) welcoming a new customer to a small local business.';

export function aiTestHandler(ai: Ai) {
  return defineJob(aiTestJob, async ({ jobId }): Promise<AiTestResult> => {
    const { text } = await ai.generateText('ai.test', {
      input: AI_TEST_PROMPT,
      maxOutputTokens: 60,
      jobId,
    });
    return { text };
  });
}
