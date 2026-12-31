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
  /**
   * Set by scheduleTask and the registry actions (day 15): the scheduled_tasks row this run belongs
   * to. runJob runs the handler only while this job is still the task's current run (the task was
   * not paused, cancelled, rescheduled or run already), so a superseded job never does the work.
   */
  scheduledTaskId: z.uuid().optional(),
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
  /**
   * BullMQ priority (day 9). Jobs without one run before prioritized jobs in the same queue, so
   * interactive work (Write with AI) has none and background work (scan drafting, search memory)
   * sets one, e.g. BACKGROUND_PRIORITY.
   */
  readonly priority?: number;
  /**
   * How often BullMQ tries the job (default 5, about 30 seconds). 10 is about 17 minutes: for work that must outlive a
   * short outage of the database and is not tried again by anything else.
   */
  readonly attempts?: number;
  /**
   * True: also runs while the deletion of the business is scheduled (D36). Only for what a deletion itself needs;
   * every other job waits, and goes on when the deletion is cancelled.
   */
  readonly whileLocked?: boolean;
  /**
   * For a task that repeats itself, or that must happen in the end (a clean-up): when its job failed for good, the
   * scheduled task goes back in line this much later instead of ending as `failed` (Week 10). Nobody would start it again.
   */
  readonly restartAfterMs?: number;
}

/** The priority of background jobs that a person is not waiting on. */
export const BACKGROUND_PRIORITY = 10;

/** Priority by job name, filled by jobType(), read by the outbox relay (relay.ts). */
const PRIORITIES = new Map<string, number>();

/** The BullMQ priority of a job type (0: none, runs first). */
export function jobPriority(name: string): number {
  return PRIORITIES.get(name) ?? 0;
}

/** Attempts by job name, for the types that set them. */
const ATTEMPTS = new Map<string, number>();

/** The BullMQ attempts of a job type; undefined: the queue's default. */
export function jobAttempts(name: string): number | undefined {
  return ATTEMPTS.get(name);
}

/** Every job type by name, filled by jobType() (day 15: the registry queues a task's job again). */
const TYPES = new Map<string, JobType>();

/**
 * The job type with this name, if its module was loaded. Every job type lives in packages/queue or
 * packages/gateway, which the API and the worker both load.
 */
export function findJobType(name: string): JobType | undefined {
  return TYPES.get(name);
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
  if (
    spec.priority !== undefined &&
    (!Number.isInteger(spec.priority) || spec.priority < 0 || spec.priority > 2_097_151)
  ) {
    throw new Error(`Job ${spec.name}: priority must be an integer from 0 to 2,097,151.`);
  }
  if (spec.priority !== undefined && spec.priority > 0) PRIORITIES.set(spec.name, spec.priority);
  if (spec.attempts !== undefined) {
    if (!Number.isInteger(spec.attempts) || spec.attempts < 1 || spec.attempts > 20) {
      throw new Error(`Job ${spec.name}: attempts must be an integer from 1 to 20.`);
    }
    ATTEMPTS.set(spec.name, spec.attempts);
  }
  const type = Object.freeze({ ...spec });
  TYPES.set(spec.name, type as unknown as JobType);
  return type;
}
