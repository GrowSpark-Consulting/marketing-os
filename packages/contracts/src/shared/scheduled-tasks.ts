/**
 * The scheduled-task registry (V1 plan 3.7, Module 6; Week 2 plan day 8). Every delayed or repeating
 * job of every module is recorded here (CLAUDE.md rule 8), so Module 6 can list them and the team can
 * pause, reschedule, cancel, run now and retry any of them. The Module 6 screen is P1 and comes later;
 * the registry and its API are built from day 8.
 *
 * GET  /api/v1/businesses/{businessId}/scheduled-tasks  ?module&status&createdBy&from&to&includeSystem&cursor&limit → scheduledTaskListSchema (any member)
 * GET  /api/v1/businesses/{businessId}/scheduled-tasks/{taskId}                            → scheduledTaskSchema (any member)
 * POST /api/v1/businesses/{businessId}/scheduled-tasks/{taskId}/pause                      → scheduledTaskSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/scheduled-tasks/{taskId}/resume                     → scheduledTaskSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/scheduled-tasks/{taskId}/reschedule  rescheduleTaskRequestSchema → scheduledTaskSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/scheduled-tasks/{taskId}/cancel                     → scheduledTaskSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/scheduled-tasks/{taskId}/run-now                    → scheduledTaskSchema (Owner, Admin, Editor)
 * POST /api/v1/businesses/{businessId}/scheduled-tasks/{taskId}/retry                      → scheduledTaskSchema (Owner, Admin, Editor)
 *
 * - The list is ordered by next run (soonest first), then newest. `from`/`to` filter the next run (or
 *   the last run for finished tasks), as UTC instants: [from, to).
 * - Every action checks the role, writes an activity entry, and is idempotent with an Idempotency-Key
 *   (D15). A task that needs approval keeps its approval rules when rescheduled or run now (V1 plan
 *   9.7): run now on a task whose approval is pending is 409 `approval_pending`.
 * - Allowed changes by status (else 409 `invalid_state`):
 *   pause: scheduled · resume: paused · reschedule: scheduled, paused · cancel: scheduled, paused,
 *   failed · run now: scheduled, paused · retry: failed.
 * - The worker updates the row when the job starts, finishes or fails (with a reason), so the list
 *   shows the real status. A repeating task goes back to `scheduled` with its next run after each run.
 * - Times are UTC; `timezone` is the business timezone the run time and repeat rule were set in.
 *
 * Day 15 (built; additive, all optional so existing mocks keep parsing):
 * - System tasks (`system: true`, e.g. the daily Facebook check) are left out of the list unless
 *   `includeSystem=true`; they can be viewed but not changed (409 `system_task`).
 * - Answers: 200 with the task. When the task needs approval (it has `approval`) and the member's
 *   role cannot approve (Editor; the AI outside Autopilot limits), reschedule, run now and retry do
 *   not change the task yet: 202 with the unchanged task and `pendingChange`, and the change waits
 *   in the Approvals inbox (V1 plan 9.7); approving it applies it. Owner and Admin changes are
 *   self-approved (200). While the task's own approval or a change is pending, reschedule, run now
 *   and retry are 409 `approval_pending`. Resume keeps the approved time; when that time has passed
 *   while paused, resume of such a task is a run now (same rules). Pause and cancel need no approval
 *   (they stop work).
 * - Reschedule: `runAt` must be in the future (400 on `runAt`); `pattern` only for a repeating task
 *   (400 on `pattern`). The task takes the business's current timezone.
 * - Run now twice: the second answers 200 with the same queued run (the task runs once).
 * - Activity actions: `scheduled_task.paused`, `.resumed`, `.rescheduled`, `.cancelled`,
 *   `.run_now`, `.retried` (entity scheduled_task).
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import { apiListSchema, paginationQuerySchema } from './api.js';
import { actorTypeSchema } from './context.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

export const SCHEDULED_TASK_STATUSES = [
  'scheduled',
  'running',
  'done',
  'failed',
  'paused',
  'cancelled',
] as const;
export const scheduledTaskStatusSchema = z.enum(SCHEDULED_TASK_STATUSES);
export type ScheduledTaskStatus = z.infer<typeof scheduledTaskStatusSchema>;

/** Modules that schedule work. More are added as modules arrive (additive). */
export const SCHEDULED_TASK_MODULES = [
  'platform',
  'brain',
  'contacts',
  'meta_ads',
  'website',
  'messaging',
  'social',
  'automation',
  'media',
] as const;
export const scheduledTaskModuleSchema = z.enum(SCHEDULED_TASK_MODULES);

export const SCHEDULED_TASK_CONFLICT_REASONS = [
  'invalid_state',
  'approval_pending',
  /** Day 15: a system task (`system: true`) cannot be changed by the team. */
  'system_task',
] as const;

/** A change that waits for approval (day 15). */
export const SCHEDULED_TASK_CHANGES = ['reschedule', 'run_now', 'retry'] as const;
export const scheduledTaskChangeSchema = z.enum(SCHEDULED_TASK_CHANGES);
export type ScheduledTaskChange = z.infer<typeof scheduledTaskChangeSchema>;

/**
 * A repeat rule: a 5-field cron pattern (minute hour day-of-month month day-of-week), read in
 * `timezone`. Example: `0 9 * * 1` = Mondays at 09:00.
 */
export const cronPatternSchema = z
  .string()
  .trim()
  .regex(/^(\S+\s+){4}\S+$/, { error: 'Use a 5-field cron pattern, e.g. "0 9 * * 1"' })
  .max(100);

export const scheduledTaskSchema = z.strictObject({
  id: uuid,
  module: scheduledTaskModuleSchema,
  /** The job name, e.g. `media.cleanup`. */
  kind: z.string(),
  /** What the list shows, e.g. "Publish post: Diwali offer". */
  title: z.string(),
  status: scheduledTaskStatusSchema,
  /** The first (or only) run time. */
  runAt: isoDate,
  /** Null for a one-off task. */
  repeat: z.strictObject({ pattern: z.string() }).nullable(),
  timezone: z.string(),
  /** Null when nothing more will run (done, cancelled, failed). */
  nextRunAt: isoDate.nullable(),
  lastRunAt: isoDate.nullable(),
  lastResult: z.enum(['succeeded', 'failed']).nullable(),
  /** A short code, e.g. SERVICE_UNAVAILABLE; plain words are the web app's. */
  failureReason: z.string().nullable(),
  createdBy: activityActorSchema,
  /** The approval this task waits for or was approved by, when it needs one. */
  approval: z
    .strictObject({
      id: uuid,
      status: z.enum(['pending', 'approved', 'rejected', 'expired', 'cancelled']),
    })
    .nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  /**
   * Day 15 (optional for now; the API always sends it): a system task, hidden from the list by
   * default; it cannot be paused, moved or cancelled.
   */
  system: z.boolean().optional(),
  /**
   * Day 15 (optional for now; the API always sends it): a reschedule or run now waiting in the
   * Approvals inbox; null when none.
   */
  pendingChange: z
    .strictObject({
      approvalId: uuid,
      change: scheduledTaskChangeSchema,
      /** The requested run time (reschedule); null for run now. */
      runAt: isoDate.nullable(),
    })
    .nullable()
    .optional(),
});
export type ScheduledTask = z.infer<typeof scheduledTaskSchema>;
export const scheduledTaskListSchema = apiListSchema(scheduledTaskSchema);
export type ScheduledTaskList = z.infer<typeof scheduledTaskListSchema>;

export const listScheduledTasksQuerySchema = paginationQuerySchema
  .extend({
    cursor: z.string().min(1).optional(),
    module: scheduledTaskModuleSchema.optional(),
    status: scheduledTaskStatusSchema.optional(),
    /** Who created the task: a person, the AI or the system. */
    createdBy: actorTypeSchema.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    /** Day 15: `true` lists system tasks too (hidden by default). */
    includeSystem: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
  })
  .refine(
    (q) => q.from === undefined || q.to === undefined || Date.parse(q.from) < Date.parse(q.to),
    { error: '`from` must be before `to`', path: ['from'] },
  );
export type ListScheduledTasksQuery = z.input<typeof listScheduledTasksQuerySchema>;

/** New run time (UTC, in the future); for a repeating task, optionally a new pattern. */
export const rescheduleTaskRequestSchema = z.strictObject({
  runAt: isoDate,
  pattern: cronPatternSchema.optional(),
});
export type RescheduleTaskRequest = z.infer<typeof rescheduleTaskRequestSchema>;
