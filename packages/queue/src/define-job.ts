/**
 * defineJob(type, handler) and runJob (Week 1 plan day 5): every background job runs through here.
 *
 * For each run, in this order:
 * 1. The payload is validated with the job's Zod schema. Invalid → the job fails without retrying.
 * 2. The business must exist, not be deleted and not be suspended; otherwise the job fails without
 *    retrying (a suspended business does no work).
 *    A business whose deletion is scheduled (D36) is locked: its jobs wait (JobPostponedError), without using up an
 *    attempt, except those marked `whileLocked`.
 * 3. The handler runs inside a job context (packages/core, context.ts): business ID, tenant client
 *    (`ctx.db`), actor (system or AI), the user who asked for it, the job ID as request ID and the
 *    request's correlation ID.
 * 4. Start, finish and failure are logged with IDs only (job, business, correlation), never the
 *    payload. Failures that will not be retried again are reported to Sentry.
 *
 * Retry rules: an outage (database, Redis, OpenAI: SERVICE_UNAVAILABLE) or an unexpected error is
 * retried with exponential backoff (5 attempts, queues.ts). An AppError for a client-side problem
 * (4xx: not found, allowance reached, invalid input) is final: retrying cannot change it.
 *
 * While the database cannot be reached a job is not used up (Week 10): after its last attempt it is put back
 * (JobPostponedError) and looks again every few minutes, for a day. Before, an outage longer than its 30 seconds of
 * retries ended it, and a repeating task never came back: its row still said `scheduled`.
 *
 * A job that was running when its worker died is run again. After MAX_CRASHES times it is given up as
 * `worker_crashed`, loudly: it probably brings the worker down itself.
 *
 * Scheduled tasks (rule 8): a job queued by scheduleTask has a scheduled_tasks row (queue_job_id =
 * the job ID). Its status follows the run: `running` at the start, `done` when finished, `failed` with
 * the error code when it will not be retried again. These updates never fail a finished job.
 * From day 15 the payload names its task (`scheduledTaskId`) and the start is a claim: the row turns
 * `running` only while this job is its current one and it is `scheduled` (or `running`, a retry of
 * the same job). Otherwise the task was paused, cancelled, rescheduled or already run through the
 * registry, and the job is refused as `task_not_current` without running the handler.
 *
 * What BullMQ stores as the failure reason is only an error code (e.g. SERVICE_UNAVAILABLE), never a
 * message, so no provider text or customer data ends up in Redis.
 */
import {
  AppError,
  getContext,
  runWithContext,
  type ErrorReporter,
  type ExecutionContext,
  type Logger,
  type TenantDatabase,
} from '@marketing-os/core';
import { classifyDatabaseError } from '@marketing-os/db';
import { UnrecoverableError } from 'bullmq';
import type { z } from 'zod';
import type { JobPayloadSchema, JobType } from './job-type.js';
import { restartTask } from './schedule.js';

export interface JobHandlerArgs<P> {
  payload: P;
  jobId: string;
  /** 1 for the first run. */
  attempt: number;
  /**
   * Whether a failure with this error will be retried: false on the last attempt (unless the database is down: the job
   * waits for it) and for errors that are final (4xx AppError, unrecoverable). A handler uses it to record a final failure on its
   * own rows (e.g. a scan's `failed` state) before rethrowing.
   */
  willRetry: (error: unknown) => boolean;
  /** Child logger with the job's IDs. Metadata only: never log prompts or customer data. */
  logger: Logger;
  ctx: ExecutionContext;
}

export type JobHandler<P, R> = (args: JobHandlerArgs<P>) => Promise<R>;

export interface JobDefinition<S extends JobPayloadSchema = JobPayloadSchema, R = unknown> {
  readonly type: JobType<S>;
  readonly handler: JobHandler<z.output<S>, R>;
  /**
   * What the job does to its own record when it is given up without running again (`worker_crashed`): the same as its
   * handler does after a last failure, for example mark an import `failed`. Without it the record would stay `running`.
   */
  readonly givenUp?: GivenUp<z.output<S>>;
}

export type GivenUp<P> = (
  args: Pick<JobHandlerArgs<P>, 'payload' | 'ctx' | 'logger'>,
) => Promise<unknown>;

export function defineJob<S extends JobPayloadSchema, R>(
  type: JobType<S>,
  handler: JobHandler<z.output<S>, R>,
  givenUp?: GivenUp<z.output<S>>,
): JobDefinition<S, R> {
  return Object.freeze({ type, handler, ...(givenUp === undefined ? {} : { givenUp }) });
}

/** What every job run needs from the process (worker or test). */
export interface JobRuntime {
  database: TenantDatabase;
  logger: Logger;
  errorReporter: ErrorReporter;
}

/** One run of a job, as BullMQ (or a test) hands it over. */
export interface JobRun {
  id: string;
  name: string;
  data: unknown;
  /** Attempts already made before this one (BullMQ `attemptsMade`). */
  attemptsMade: number;
  /** Total attempts allowed (BullMQ `opts.attempts`). */
  maxAttempts: number;
  /** How often it was started, also when it was put back or its worker died (BullMQ `attemptsStarted`). */
  starts?: number;
  /** How often its worker died, or lost Redis, while it ran (BullMQ `stalledCounter`). */
  crashes?: number;
}

/** Why a job was refused before its handler ran. Never retried. */
export type JobRefusal =
  | 'invalid_payload'
  | 'business_not_found'
  | 'business_suspended'
  /** The scheduled task moved on (paused, cancelled, rescheduled, run already): day 15. */
  | 'task_not_current'
  /** Its worker died again and again while it ran (Week 10). */
  | 'worker_crashed';

/**
 * A job refused before its handler ran; never retried. Not a subclass of BullMQ's
 * UnrecoverableError (its constructor breaks `instanceof` for subclasses): runJob converts it.
 */
export class JobRefusedError extends Error {
  readonly reason: JobRefusal;
  constructor(reason: JobRefusal) {
    super(reason);
    this.name = 'JobRefusedError';
    this.reason = reason;
  }
}

/** How long a job of a locked business waits before it looks again (D36). */
export const LOCKED_JOB_DELAY_MS = 60 * 60 * 1000;

/** A job whose worker died this often while it ran is not run again. */
export const MAX_CRASHES = 3;
/** How long a job waits for the database after its last attempt, and how often (about a day). */
export const DATABASE_DOWN_DELAY_MS = 5 * 60 * 1000;
export const DATABASE_DOWN_WAITS = 288;

/** Not a failure: the business is locked, or the database is away. The caller puts the job back for `delayMs` (worker.ts). */
export class JobPostponedError extends Error {
  override readonly name = 'JobPostponedError';
  constructor(
    message: string,
    readonly delayMs: number,
  ) {
    super(message);
  }
}

/** The short code BullMQ keeps as the failure reason. */
export function failureCode(error: unknown): string {
  if (error instanceof JobRefusedError) return error.reason;
  if (error instanceof AppError) return error.code;
  if (classifyDatabaseError(error) === 'unavailable') return 'SERVICE_UNAVAILABLE';
  return 'INTERNAL';
}

/** True when retrying cannot help: an AppError for a client-side problem (4xx). */
export function isFinal(error: unknown): boolean {
  return (
    error instanceof UnrecoverableError ||
    error instanceof JobRefusedError ||
    (error instanceof AppError && error.status < 500)
  );
}

/** The database itself, not one slow transaction (P2028): that one may never end differently. */
function databaseIsDown(error: unknown): boolean {
  return (
    !(error instanceof AppError) &&
    classifyDatabaseError(error) === 'unavailable' &&
    (error as { code?: unknown }).code !== 'P2028'
  );
}

function isExpectedOutage(error: unknown): boolean {
  return (
    (error instanceof AppError && error.code === 'SERVICE_UNAVAILABLE') ||
    classifyDatabaseError(error) === 'unavailable'
  );
}

type ScheduledTaskUpdate = Parameters<ExecutionContext['db']['scheduledTask']['updateMany']>[0];

/**
 * Keeps the scheduled-task registry row of this job (if any; scheduleTask) in step. The registry
 * only mirrors the job for Module 6, so a failed update is logged and never fails the job itself.
 */
async function updateScheduledTask(logger: Logger, update: ScheduledTaskUpdate): Promise<void> {
  try {
    await getContext().db.scheduledTask.updateMany(update);
  } catch (error) {
    logger.warn({ err: error }, 'scheduled task status not updated');
  }
}

/**
 * Runs one job. Resolves with the handler's result; rejects with an error whose message is only a
 * failure code: an UnrecoverableError when the job must not be retried, a plain Error otherwise.
 */
export async function runJob<S extends JobPayloadSchema, R>(
  definition: JobDefinition<S, R>,
  run: JobRun,
  runtime: JobRuntime,
): Promise<R> {
  const { type } = definition;
  const attempt = run.attemptsMade + 1;
  const ids = { jobId: run.id, jobName: run.name, queue: type.queue, attempt };
  let logger = runtime.logger.child(ids);
  const started = Date.now();

  // `starts` is missing when a test runs the job itself: nobody would put it back then.
  const canWait = run.starts !== undefined && run.starts < run.maxAttempts + DATABASE_DOWN_WAITS;
  const isLast = (error: unknown) =>
    isFinal(error) || (attempt >= run.maxAttempts && !(canWait && databaseIsDown(error)));

  const fail = (error: unknown): never => {
    const code = failureCode(error);
    const final = isLast(error);
    if (!final && attempt >= run.maxAttempts) {
      logger.warn({ outcome: 'postponed', code }, 'job waits: the database cannot be reached');
      throw new JobPostponedError('database_down', DATABASE_DOWN_DELAY_MS);
    }
    const durationMs = Date.now() - started;
    if (error instanceof JobRefusedError && error.reason === 'worker_crashed') {
      logger.error({ outcome: 'failed', reason: code, crashes: run.crashes }, 'job given up');
      runtime.errorReporter.captureException(new Error(`Job given up: ${run.name}`), {
        tags: { alert: 'job_crashed_worker', jobId: run.id, jobName: run.name, queue: type.queue },
      });
    } else if (error instanceof JobRefusedError) {
      logger.warn({ outcome: 'refused', reason: code, durationMs }, 'job refused');
    } else if (isExpectedOutage(error) && !final) {
      logger.warn({ outcome: 'retry', code, durationMs }, 'job failed: dependency unavailable');
    } else {
      logger.error(
        { err: error, outcome: final ? 'failed' : 'retry', code, durationMs },
        'job failed',
      );
    }
    // Sentry: once, when the job will not be retried again, and not for refusals or client errors.
    if (
      final &&
      !(error instanceof JobRefusedError) &&
      !(error instanceof AppError && error.status < 500)
    ) {
      runtime.errorReporter.captureException(error, {
        tags: { jobId: run.id, jobName: run.name, queue: type.queue },
      });
    }
    throw isFinal(error) ? new UnrecoverableError(code) : new Error(code);
  };

  const parsed = type.schema.safeParse(run.data);
  if (!parsed.success) {
    // Paths and codes only: the payload's values are never logged.
    logger.warn(
      { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: i.code })) },
      'job payload invalid',
    );
    return fail(new JobRefusedError('invalid_payload'));
  }
  const payload = parsed.data;
  logger = logger.child({ businessId: payload.businessId, correlationId: payload.correlationId });

  let business: { status: string; deletionDueAt: Date | null } | null;
  try {
    business = await runtime.database.forBusiness(payload.businessId).business.findFirst({
      where: { deletedAt: null },
      select: { status: true, deletionDueAt: true },
    });
  } catch (error) {
    return fail(error);
  }
  if (business === null) return fail(new JobRefusedError('business_not_found'));
  if (business.status === 'suspended') {
    // A repeating task waits: refused, it would not come back when the business does.
    if (type.restartAfterMs === undefined) return fail(new JobRefusedError('business_suspended'));
    throw new JobPostponedError('business_suspended', LOCKED_JOB_DELAY_MS);
  }
  if (business.deletionDueAt instanceof Date && type.whileLocked !== true) {
    logger.info({ outcome: 'postponed' }, 'job waits: the business is locked');
    throw new JobPostponedError('business_locked', LOCKED_JOB_DELAY_MS);
  }

  return runWithContext(
    {
      requestId: run.id,
      correlationId: payload.correlationId,
      actorType: type.actor,
      database: runtime.database,
      businessId: payload.businessId,
      ...(payload.userId === undefined ? {} : { userId: payload.userId }),
    },
    async () => {
      const taskId = payload.scheduledTaskId;
      if (taskId !== undefined) {
        // The claim (day 15): a database outage here fails the run and it is retried.
        let claimed: number;
        try {
          claimed = (
            await getContext().db.scheduledTask.updateMany({
              where: { id: taskId, queueJobId: run.id, status: { in: ['scheduled', 'running'] } },
              data: { status: 'running', lastRunAt: new Date() },
            })
          ).count;
        } catch (error) {
          return fail(error);
        }
        if (claimed === 0) return fail(new JobRefusedError('task_not_current'));
      }
      /** The task's row after its last run failed: `failed`, or back in line (restartAfterMs). */
      const endTask = async (error: unknown) => {
        const failed = { lastResult: 'failed' as const, failureReason: failureCode(error) };
        if (taskId !== undefined && type.restartAfterMs !== undefined) {
          const runAt = new Date(Date.now() + type.restartAfterMs);
          try {
            await getContext().db.$transaction((tx) => restartTask(tx, taskId, runAt, failed));
            return;
          } catch (restartError) {
            logger.error({ err: restartError }, 'a repeating task could not be started again');
          }
        }
        await updateScheduledTask(logger, {
          where: { queueJobId: run.id, status: 'running' },
          data: { status: 'failed', nextRunAt: null, ...failed },
        });
      };
      if ((run.crashes ?? 0) >= MAX_CRASHES) {
        const crashed = new JobRefusedError('worker_crashed');
        try {
          await definition.givenUp?.({ payload, ctx: getContext(), logger });
        } catch (error) {
          logger.error({ err: error }, 'the record of a job that was given up is not closed');
        }
        await endTask(crashed);
        return fail(crashed);
      }
      logger.info('job started');
      try {
        if (taskId === undefined) {
          // A job queued before day 15 (no task ID in the payload): matched by its job ID.
          await updateScheduledTask(logger, {
            where: { queueJobId: run.id, status: { in: ['scheduled', 'running'] } },
            data: { status: 'running', lastRunAt: new Date() },
          });
        }
        const result = await definition.handler({
          payload,
          jobId: run.id,
          attempt,
          willRetry: (error: unknown) => !isLast(error),
          logger,
          ctx: getContext(),
        });
        logger.info({ outcome: 'completed', durationMs: Date.now() - started }, 'job completed');
        await updateScheduledTask(logger, {
          where: { queueJobId: run.id, status: 'running' },
          data: { status: 'done', lastResult: 'succeeded', nextRunAt: null, failureReason: null },
        });
        return result;
      } catch (error) {
        if (isLast(error)) await endTask(error);
        return fail(error);
      }
    },
  );
}
