/**
 * Changes to a scheduled task that keep its approval rules (V1 plan 9.7; Week 3 plan day 20:
 * "rescheduling a start date runs the guardrails and approval rules again"). Built on day 15 with
 * the registry API (registry.ts).
 *
 * A task that needs approval has `approval_id`, or starts a campaign (day 19). Rescheduling it, running it now or retrying it goes
 * through the gateway as the action `scheduled_task.change` (`gateway.authorize`, authorizeOnly):
 * - an Owner or Admin is self-approved and the change is applied at once (logged with
 *   `selfApproved`);
 * - an Editor (or the AI outside its Autopilot limits) gets a pending approval in the Approvals
 *   inbox, marked on the task (`pending_approval_id`) in the same transaction; approving it queues
 *   the job below, which applies the change.
 *
 * `assertChangeAllowed` is the one check for a change, run by the registry before asking, by the
 * gateway (the action's `check`) when asking, and again on approve and in the job.
 */
import {
  cronPatternSchema,
  scheduledTaskChangeSchema,
  type ScheduledTaskChange,
  type ScheduledTaskStatus,
} from '@marketing-os/contracts';
import { ConflictError, getContext, recordActivity, ValidationError } from '@marketing-os/core';
import type { ScheduledTask } from '@marketing-os/db';
import {
  defineJob,
  jobPayloadBaseSchema,
  jobType,
  queueTaskRun,
  taskRunJobId,
} from '@marketing-os/queue';
import { z } from 'zod';
import { defineAction } from '../actions.js';
import { adSpendOf } from '../ad-guardrails.js';
import {
  adActionOfStart,
  assertStartNotHeld,
  liftStoppedStart,
  moveCampaignStart,
} from '../meta/campaign-schedule.js';
import { metaCampaignStartJob } from '../meta/jobs.js';

const isoDate = z.iso.datetime({ offset: false });

/** Statuses each registry action is allowed from (contracts scheduled-tasks.ts). */
export const ALLOWED_FROM = {
  pause: ['scheduled'],
  resume: ['paused'],
  reschedule: ['scheduled', 'paused'],
  cancel: ['scheduled', 'paused', 'failed'],
  run_now: ['scheduled', 'paused'],
  retry: ['failed'],
} as const satisfies Record<string, readonly ScheduledTaskStatus[]>;
export type RegistryAction = keyof typeof ALLOWED_FROM;

/** The task row with what the checks and the view need. */
export type TaskRow = ScheduledTask & {
  approval: { id: string; status: string } | null;
  pendingApproval: { id: string; status: string; payload: unknown } | null;
};

export const TASK_INCLUDE = {
  approval: { select: { id: true, status: true } },
  pendingApproval: { select: { id: true, status: true, payload: true } },
} as const;

export function taskConflict(
  reason: 'invalid_state' | 'approval_pending' | 'system_task',
  status: string,
): ConflictError {
  const message =
    reason === 'system_task'
      ? 'This is a system task: it cannot be changed.'
      : reason === 'approval_pending'
        ? 'This task is waiting for an approval.'
        : `This task is ${status}: that change is not possible now.`;
  return new ConflictError(message, { details: { reason, status } });
}

export function assertStatus(row: TaskRow, action: RegistryAction): void {
  if (row.hidden) throw taskConflict('system_task', row.status);
  if (!(ALLOWED_FROM[action] as readonly string[]).includes(row.status)) {
    throw taskConflict('invalid_state', row.status);
  }
}

function fieldError(path: string, code: string, message: string): ValidationError {
  return new ValidationError(message, { details: { issues: [{ path, code, message }] } });
}

/** A reschedule's new time and pattern (400 on the field). */
export function assertRescheduleInput(
  row: TaskRow,
  runAt: Date,
  pattern: string | null,
  now: Date,
): void {
  if (runAt.getTime() <= now.getTime()) {
    throw fieldError('runAt', 'not_in_future', 'Choose a time in the future.');
  }
  if (pattern !== null && row.repeatPattern === null) {
    throw fieldError('pattern', 'not_repeating', 'This task does not repeat.');
  }
}

/**
 * Changing when it runs needs the approval rules: the task carries out an approval, or it switches on a
 * campaign (day 19). An Owner's own campaign has no approval, and moving its start is still a decision
 * about money.
 */
export const needsApprovalRules = (row: Pick<TaskRow, 'approvalId' | 'kind'>): boolean =>
  row.approvalId !== null || row.kind === metaCampaignStartJob.name;

/** True while the task's reschedule or run now waits for approval. */
export function hasPendingChange(row: TaskRow): boolean {
  return row.pendingApproval !== null && row.pendingApproval.status === 'pending';
}

/**
 * Everything a change of an approval-class task needs: state, input, and no approval pending (the
 * task's own, or an earlier change). `pendingChangeId`: the approval being decided now (on approve
 * and in the job it is the pending change itself).
 */
export function assertChangeAllowed(
  row: TaskRow,
  change: ScheduledTaskChange,
  runAt: Date | null,
  pattern: string | null,
  now: Date,
  pendingChangeId: string | null = null,
): void {
  assertStatus(row, change);
  if (change === 'reschedule') {
    if (runAt === null) throw fieldError('runAt', 'required', 'A new time is required.');
    assertRescheduleInput(row, runAt, pattern, now);
  }
  if (row.approval !== null && row.approval.status === 'pending') {
    throw taskConflict('approval_pending', row.status);
  }
  if (hasPendingChange(row) && row.pendingApproval?.id !== pendingChangeId) {
    throw taskConflict('approval_pending', row.status);
  }
}

export async function loadTask(taskId: string): Promise<TaskRow | null> {
  if (!z.uuid().safeParse(taskId).success) return null;
  return getContext().db.scheduledTask.findFirst({ where: { id: taskId }, include: TASK_INCLUDE });
}

export interface ApplyMeta {
  /** The approval that allowed it (after approval), else how the gateway allowed it. */
  approvalId?: string;
  selfApproved?: boolean;
  autopilot?: boolean;
  /** It ends the hold of a campaign whose start an Owner or Admin stopped here (D48). */
  liftsHold?: boolean;
}

const ACTIVITY: Record<ScheduledTaskChange, string> = {
  reschedule: 'scheduled_task.rescheduled',
  run_now: 'scheduled_task.run_now',
  retry: 'scheduled_task.retried',
};

/**
 * Applies a reschedule, run now or retry to `row` as read: one conditional update (the status and
 * the current job, so a concurrent change or the worker's claim wins cleanly), the new run through
 * the outbox, and the activity entry, in one transaction. False when the task changed meanwhile.
 */
export async function applyChange(
  row: TaskRow,
  change: ScheduledTaskChange,
  runAt: Date | null,
  pattern: string | null,
  now: Date,
  meta: ApplyMeta = {},
): Promise<boolean> {
  const ctx = getContext();
  return ctx.db.$transaction(async (tx) => {
    let jobId: string | null;
    let runFor: Date;
    let data: Parameters<typeof tx.scheduledTask.updateMany>[0]['data'];
    if (change === 'reschedule') {
      if (runAt === null) throw new Error('A reschedule needs a time.');
      const business = await tx.business.findFirst({ select: { timezone: true } });
      // A paused task keeps waiting (no job) with its new time; resume queues it.
      jobId = row.status === 'paused' ? null : taskRunJobId(row.id);
      runFor = runAt;
      data = {
        runAt,
        nextRunAt: runAt,
        timezone: business?.timezone ?? row.timezone,
        ...(pattern === null ? {} : { repeatPattern: pattern }),
        queueJobId: jobId,
      };
    } else {
      jobId = taskRunJobId(row.id);
      runFor = now;
      data = { status: 'scheduled', nextRunAt: now, queueJobId: jobId };
    }
    if (meta.approvalId !== undefined && row.pendingApprovalId === meta.approvalId) {
      data.pendingApprovalId = null;
    }
    const changed = await tx.scheduledTask.updateMany({
      where: { id: row.id, status: row.status, queueJobId: row.queueJobId },
      data,
    });
    if (changed.count === 0) return false;
    if (jobId !== null) await queueTaskRun(tx, row, runFor, jobId);
    if (row.kind === metaCampaignStartJob.name && change !== 'retry') {
      await moveCampaignStart(tx, row.id, runFor);
    }
    if (meta.liftsHold === true) await liftStoppedStart(tx, row.id);
    await recordActivity(
      ACTIVITY[change],
      { type: 'scheduled_task', id: row.id },
      null,
      {
        kind: row.kind,
        from: row.status,
        ...(change === 'reschedule'
          ? {
              runAt: runFor.toISOString(),
              previousRunAt: row.nextRunAt?.toISOString() ?? null,
              ...(pattern === null ? {} : { pattern }),
            }
          : {}),
        ...(meta.approvalId === undefined ? {} : { approvalId: meta.approvalId }),
        ...(meta.selfApproved === undefined ? {} : { selfApproved: meta.selfApproved }),
        ...(meta.autopilot === true ? { autopilot: true } : {}),
        ...(meta.liftsHold === true ? { holdLifted: 'start_stopped' } : {}),
      },
      tx,
    );
    return true;
  });
}

// ---- The action and its job ------------------------------------------------------------------------

export const SCHEDULED_TASK_CHANGE_ACTION = 'scheduled_task.change';

const changeInputSchema = z
  .strictObject({
    taskId: z.uuid(),
    /** Shown in the Approvals inbox; must be the task's title (checked). */
    taskTitle: z.string().max(200),
    change: scheduledTaskChangeSchema,
    /** Reschedule only. */
    runAt: isoDate.nullable(),
    pattern: cronPatternSchema.nullable(),
  })
  .refine((input) => (input.change === 'reschedule') === (input.runAt !== null), {
    error: 'runAt is required for a reschedule and only then',
    path: ['runAt'],
  })
  .refine((input) => input.change === 'reschedule' || input.pattern === null, {
    error: 'pattern is only for a reschedule',
    path: ['pattern'],
  });
export type ScheduledTaskChangeInput = z.infer<typeof changeInputSchema>;

export function changeInputOf(payload: unknown): ScheduledTaskChangeInput | null {
  const parsed = changeInputSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/** Applies an approved change. The payload holds IDs and the requested time only (rule 8). */
export const scheduledTaskChangeJob = jobType({
  name: 'scheduled_task.change',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    taskId: z.uuid(),
    change: scheduledTaskChangeSchema,
    runAt: isoDate.nullable(),
    pattern: cronPatternSchema.nullable(),
    approvalId: z.uuid().optional(),
  }),
});

const DESCRIBE: Record<ScheduledTaskChange, string> = {
  reschedule: 'Move',
  run_now: 'Run now',
  retry: 'Run again',
};

/** For the gateway's action registry (API) and the approvals service. */
export function scheduledTaskChangeAction(now: () => Date = () => new Date()) {
  return defineAction({
    type: SCHEDULED_TASK_CHANGE_ACTION,
    permission: 'drafts.write',
    needsApproval: true,
    authorizeOnly: true,
    input: changeInputSchema,
    job: scheduledTaskChangeJob,
    toJobPayload: (input, base) => ({
      ...base,
      taskId: input.taskId,
      change: input.change,
      runAt: input.runAt,
      pattern: input.pattern,
    }),
    describe: (input) => ({
      title: `${DESCRIBE[input.change]}: ${input.taskTitle}`.slice(0, 200),
      summary:
        input.change === 'reschedule'
          ? 'Change when this scheduled task runs.'
          : 'Run this scheduled task now instead of at its planned time.',
      details: [
        { label: 'Task', value: input.taskTitle },
        ...(input.runAt === null ? [] : [{ label: 'New time (UTC)', value: input.runAt }]),
        ...(input.pattern === null ? [] : [{ label: 'Repeats', value: input.pattern }]),
      ],
    }),
    // Same conservative measure as any live change: Autopilot needs `allowLiveChanges`.
    limits: (_input, ad) => ({ ...adSpendOf(ad), changesLive: true }),
    /** The start of a campaign: its budget is checked against the monthly limit from the new start on. */
    async adAction(input) {
      const row = await loadTask(input.taskId);
      if (row?.kind !== metaCampaignStartJob.name) return undefined;
      return adActionOfStart(row.id, input.runAt === null ? null : new Date(input.runAt), now());
    },
    async check(input) {
      const row = await loadTask(input.taskId);
      if (row === null || !needsApprovalRules(row) || row.title !== input.taskTitle) {
        throw taskConflict('invalid_state', row?.status ?? 'unknown');
      }
      // On approve the pending change is this request itself: allowed.
      const pendingId = hasPendingChange(row) ? (row.pendingApproval?.id ?? null) : null;
      assertChangeAllowed(
        row,
        input.change,
        input.runAt === null ? null : new Date(input.runAt),
        input.pattern,
        now(),
        pendingId,
      );
      await assertStartNotHeld(row.id, input.change, now(), pendingId !== null);
    },
  });
}

export const RESTART_STOPPED_ACTION = 'meta.campaign.restart_stopped';

const restartInputSchema = z.strictObject({
  taskId: z.uuid(),
  taskTitle: z.string().max(200),
  /** Null: now. */
  runAt: isoDate.nullable(),
});

/**
 * Starting a campaign's planned start again after an Owner or Admin stopped it (D48). Who may is a row of the
 * policy table (Owner and Admin; nobody else can even ask), and the spend limits are checked for the new start.
 * The registry applies it itself, so the job below is never queued.
 */
export function restartStoppedAction(now: () => Date = () => new Date()) {
  return defineAction({
    type: RESTART_STOPPED_ACTION,
    permission: 'approvals.decide',
    needsApproval: false,
    authorizeOnly: true,
    input: restartInputSchema,
    job: scheduledTaskChangeJob,
    toJobPayload: (input, base) => ({
      ...base,
      taskId: input.taskId,
      change: 'run_now' as const,
      runAt: null,
      pattern: null,
    }),
    describe: (input) => ({
      title: `Start again: ${input.taskTitle}`.slice(0, 200),
      summary: 'Start a campaign again whose planned start was stopped.',
      details: [{ label: 'Task', value: input.taskTitle }],
    }),
    adAction: (input) =>
      adActionOfStart(input.taskId, input.runAt === null ? null : new Date(input.runAt), now()),
  });
}

/**
 * The job queued on approve: applies the change unless the task moved on meanwhile (then it is
 * skipped and its pending mark cleared). Runs as the system; the entry names the approval.
 */
export function scheduledTaskChangeHandler(now: () => Date = () => new Date()) {
  return defineJob(scheduledTaskChangeJob, async ({ payload, logger }) => {
    const row = await loadTask(payload.taskId);
    if (row === null) return { outcome: 'skipped' as const };
    const runAt = payload.runAt === null ? null : new Date(payload.runAt);
    const at = now();
    let applied = false;
    try {
      assertChangeAllowed(row, payload.change, runAt, payload.pattern, at, payload.approvalId);
      await assertStartNotHeld(row.id, payload.change, at, true);
      applied = await applyChange(row, payload.change, runAt, payload.pattern, at, {
        ...(payload.approvalId === undefined ? {} : { approvalId: payload.approvalId }),
      });
    } catch (error) {
      if (!(error instanceof ConflictError || error instanceof ValidationError)) throw error;
    }
    if (!applied) {
      logger.info({ outcome: 'skipped' }, 'scheduled task change skipped: the task moved on');
      if (payload.approvalId !== undefined) {
        await getContext().db.scheduledTask.updateMany({
          where: { id: row.id, pendingApprovalId: payload.approvalId },
          data: { pendingApprovalId: null },
        });
      }
      return { outcome: 'skipped' as const };
    }
    return { outcome: 'applied' as const };
  });
}
