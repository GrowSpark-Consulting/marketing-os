/**
 * Job types (Week 1 plan day 5): the name, queue, payload schema and actor of every background job.
 * A job type is shared by the code that queues the job (API, other jobs) and the worker that runs
 * it (defineJob, define-job.ts).
 *
 * Every payload carries `businessId` and `correlationId` (CLAUDE.md rule 8): the worker runs the job
 * inside that business's context, and the correlation ID ties its logs to the request that queued
 * it. `userId` is the user who asked for the work, when there is one (AI usage is recorded per user).
 * Payloads hold IDs and small settings, never tokens, prompts or message text.
 */
import { z } from 'zod';

/** BullMQ queues. meta, messaging and publishing are added by later modules. */
export const QUEUE_NAMES = ['default', 'ai'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

/** Fields every job payload has. */
export const jobPayloadBaseSchema = z.strictObject({
  businessId: z.uuid(),
  correlationId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
  userId: z.uuid().optional(),
});
export type JobPayloadBase = z.infer<typeof jobPayloadBaseSchema>;

/** Any payload schema built from jobPayloadBaseSchema (e.g. `jobPayloadBaseSchema.extend({…})`). */
export type JobPayloadSchema = z.ZodType<JobPayloadBase, JobPayloadBase>;

/** Who the job acts as (activity log, AI rules): the system, or the AI on someone's behalf. */
export type JobActor = 'system' | 'ai';

export interface JobType<S extends JobPayloadSchema = JobPayloadSchema> {
  /** Lower-case dotted name, e.g. `email.invitation`, unique across queues. */
  readonly name: string;
  readonly queue: QueueName;
  readonly schema: S;
  readonly actor: JobActor;
  /**
   * Deterministic job ID for jobs that must not run twice: queueing the same ID again is ignored
   * while the job exists. Without it every job gets a new UUID v7 (never BullMQ's counter: IDs are
   * never sequential, CLAUDE.md rule 5).
   */
  readonly jobId?: (payload: z.output<S>) => string;
}

const JOB_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
/** BullMQ refuses ':' and integer-only IDs; we also keep IDs short and URL-safe. */
const JOB_ID = /^[A-Za-z0-9._-]{1,200}$/;

export function isValidJobId(id: string): boolean {
  return JOB_ID.test(id) && !/^\d+$/.test(id);
}

export function jobType<S extends JobPayloadSchema>(spec: JobType<S>): JobType<S> {
  if (!JOB_NAME.test(spec.name)) {
    throw new Error(
      `Job name "${spec.name}" must be lower-case and dotted, e.g. email.invitation.`,
    );
  }
  return Object.freeze({ ...spec });
}
