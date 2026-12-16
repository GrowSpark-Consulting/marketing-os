/**
 * The AI test job (Week 1 plan day 5): POST …/ai/test queues it, the worker makes one short
 * generation through packages/ai (task `ai.test`, light) and GET …/jobs/{jobId} shows the result.
 * Proves the whole path: API → queue → worker → AI layer → usage metering.
 *
 * The handler lives in apps/worker (it needs the AI layer); the type is here so the API can queue it.
 * The payload holds no prompt: the prompt is fixed in the handler.
 */
import { jobPayloadBaseSchema, jobType } from '../job-type.js';

export const aiTestJob = jobType({
  name: 'ai.test',
  queue: 'ai',
  actor: 'ai',
  schema: jobPayloadBaseSchema,
});

/** What the job returns (stored by BullMQ, shown by GET …/jobs/{jobId}). */
export interface AiTestResult {
  text: string;
}
