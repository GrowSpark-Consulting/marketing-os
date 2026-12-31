/**
 * The scheduled-task registry API's service (V1 plan 3.7, Module 6; Week 2 plan day 8, built on day
 * 15; contracts shared/scheduled-tasks.ts). Works on the business of the current request.
 *
 * The task row is the source of truth (queue schedule.ts): every action is one conditional update
 * on the status (and the current job), so a double click or a race with the worker changes the task
 * once; a new run is queued through the outbox in the same transaction, and an old job left in Redis
 * is skipped by runJob. Every change writes an activity entry. Approval-class tasks keep their
 * approval rules (change.ts). System tasks (`hidden`) are listed only on request and never changed.
 */
import type {
  ListScheduledTasksQuery,
  RescheduleTaskRequest,
  ScheduledTask as ScheduledTaskView,
  ScheduledTaskChange,
  ScheduledTaskList,
} from '@marketing-os/contracts';
import { getContext, NotFoundError, recordActivity, ValidationError } from '@marketing-os/core';
import { queueTaskRun, taskRunJobId } from '@marketing-os/queue';
import { userNames } from '../approvals.js';
import type { Gateway } from '../gateway.js';
import {
  assertStartNotHeld,
  holdStoppedStart,
  liftStoppedStart,
} from '../meta/campaign-schedule.js';
import {
  applyChange,
  assertChangeAllowed,
  assertRescheduleInput,
  assertStatus,
  changeInputOf,
  hasPendingChange,
  loadTask,
  needsApprovalRules,
  RESTART_STOPPED_ACTION,
  SCHEDULED_TASK_CHANGE_ACTION,
  TASK_INCLUDE,
  taskConflict,
  type TaskRow,
} from './change.js';

export interface ScheduledTasksOptions {
  /** For approval-class tasks: `authorize` with the `scheduled_task.change` action. */
  gateway: Pick<Gateway, 'authorize'>;
  now?: () => Date;
}

/** The parsed list query (contracts listScheduledTasksQuerySchema). */
export interface ListScheduledTasksInput {
  limit: number;
  cursor?: string | undefined;
  module?: ListScheduledTasksQuery['module'];
  status?: ListScheduledTasksQuery['status'];
  createdBy?: ListScheduledTasksQuery['createdBy'];
  from?: string | undefined;
  to?: string | undefined;
  includeSystem?: boolean | undefined;
}

/** The task after an action; `pending`: the change waits in the Approvals inbox (202). */
export interface TaskActionResult {
  task: ScheduledTaskView;
  pending: boolean;
}

export interface ScheduledTasks {
  list(input: ListScheduledTasksInput): Promise<ScheduledTaskList>;
  get(taskId: string): Promise<ScheduledTaskView>;
  pause(taskId: string): Promise<ScheduledTaskView>;
  resume(taskId: string): Promise<TaskActionResult>;
  reschedule(taskId: string, input: RescheduleTaskRequest): Promise<TaskActionResult>;
  cancel(taskId: string): Promise<ScheduledTaskView>;
  runNow(taskId: string): Promise<TaskActionResult>;
  retry(taskId: string): Promise<TaskActionResult>;
}

// ---- Views ------------------------------------------------------------------------------------------

const iso = (date: Date | null) => date?.toISOString() ?? null;

function pendingChangeOf(row: TaskRow): ScheduledTaskView['pendingChange'] {
  if (!hasPendingChange(row) || row.pendingApproval === null) return null;
  const input = changeInputOf(row.pendingApproval.payload);
  if (input === null) return null;
  return { approvalId: row.pendingApproval.id, change: input.change, runAt: input.runAt };
}

export async function toTaskViews(rows: readonly TaskRow[]): Promise<ScheduledTaskView[]> {
  const names = await userNames(
    rows.flatMap((row) => (row.createdByUserId === null ? [] : [row.createdByUserId])),
  );
  return rows.map((row) => ({
    id: row.id,
    module: row.module as ScheduledTaskView['module'],
    kind: row.kind,
    title: row.title,
    status: row.status,
    runAt: row.runAt.toISOString(),
    repeat: row.repeatPattern === null ? null : { pattern: row.repeatPattern },
    timezone: row.timezone,
    nextRunAt: iso(row.nextRunAt),
    lastRunAt: iso(row.lastRunAt),
    lastResult: row.lastResult,
    failureReason: row.failureReason,
    createdBy: {
      type: row.createdByType,
      userId: row.createdByUserId,
      name: row.createdByUserId === null ? null : (names.get(row.createdByUserId) ?? null),
    },
    approval:
      row.approval === null
        ? null
        : {
            id: row.approval.id,
            status: row.approval.status as NonNullable<ScheduledTaskView['approval']>['status'],
          },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    system: row.hidden,
    pendingChange: pendingChangeOf(row),
  }));
}

// ---- Cursor: next run ascending (none last), then newest ---------------------------------------------

/** `n.<epoch ms>.<id>` after a task with a next run; `z.<id>` after one without. */
const CURSOR =
  /^(?:n\.(\d{1,15})|z)\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function cursorOf(row: TaskRow): string {
  return row.nextRunAt === null ? `z.${row.id}` : `n.${String(row.nextRunAt.getTime())}.${row.id}`;
}

function afterCursor(cursor: string) {
  const match = CURSOR.exec(cursor);
  if (match === null) throw new ValidationError('The cursor is invalid.');
  const id = (match[2] ?? '').toLowerCase();
  if (match[1] === undefined) return { nextRunAt: null, id: { lt: id } };
  const at = new Date(Number(match[1]));
  return {
    OR: [{ nextRunAt: { gt: at } }, { nextRunAt: at, id: { lt: id } }, { nextRunAt: null }],
  };
}

export function createScheduledTasks(options: ScheduledTasksOptions): ScheduledTasks {
  const now = options.now ?? (() => new Date());

  async function load(taskId: string): Promise<TaskRow> {
    const row = await loadTask(taskId);
    if (row === null) throw new NotFoundError();
    return row;
  }

  async function oneView(row: TaskRow): Promise<ScheduledTaskView> {
    const [task] = await toTaskViews([row]);
    if (task === undefined) throw new NotFoundError();
    return task;
  }

  const view = async (taskId: string) => oneView(await load(taskId));

  /** After a lost race: the current status in a 409. */
  async function lostRace(taskId: string): Promise<never> {
    const current = await load(taskId);
    throw taskConflict(current.hidden ? 'system_task' : 'invalid_state', current.status);
  }

  /** Pause and cancel: no new run; they stop work, so no approval is needed. A campaign's start: D48. */
  async function stop(taskId: string, action: 'pause' | 'cancel'): Promise<ScheduledTaskView> {
    const row = await load(taskId);
    assertStatus(row, action);
    const changed = await getContext().db.$transaction(async (tx) => {
      const result = await tx.scheduledTask.updateMany({
        where: { id: row.id, status: row.status, queueJobId: row.queueJobId },
        data:
          action === 'pause'
            ? { status: 'paused', queueJobId: null }
            : { status: 'cancelled', queueJobId: null, nextRunAt: null },
      });
      if (result.count === 0) return false;
      const held = await holdStoppedStart(tx, row.id, now());
      await recordActivity(
        action === 'pause' ? 'scheduled_task.paused' : 'scheduled_task.cancelled',
        { type: 'scheduled_task', id: row.id },
        null,
        { kind: row.kind, from: row.status, ...(held ? { hold: 'start_stopped' } : {}) },
        tx,
      );
      return true;
    });
    if (!changed) return lostRace(taskId);
    return view(taskId);
  }

  /** The policy table and the spend limits, for a start that an Owner or Admin stopped (D48). */
  async function authorizeRestart(row: TaskRow, runAt: Date | null) {
    const decided = await options.gateway.authorize({
      type: RESTART_STOPPED_ACTION,
      input: { taskId: row.id, taskTitle: row.title, runAt: runAt?.toISOString() ?? null },
    });
    // The table says `runs` for those who get here.
    if (decided.outcome !== 'allowed') throw taskConflict('approval_pending', row.status);
    return { selfApproved: decided.selfApproved, autopilot: decided.autopilot, liftsHold: true };
  }

  /**
   * Reschedule, run now and retry. A task that needs approval goes through the gateway: self-approved
   * → applied now; otherwise the change waits for approval (marked on the task in the approval's own
   * transaction, so two requests cannot both wait).
   */
  async function change(
    row: TaskRow,
    kind: ScheduledTaskChange,
    runAt: Date | null,
    pattern: string | null,
  ): Promise<TaskActionResult> {
    const at = now();
    assertChangeAllowed(row, kind, runAt, pattern, at);
    const { lifts } = await assertStartNotHeld(row.id, kind, at);
    let meta = {};
    if (lifts) {
      meta = await authorizeRestart(row, runAt);
    } else if (needsApprovalRules(row)) {
      const decided = await options.gateway.authorize(
        {
          type: SCHEDULED_TASK_CHANGE_ACTION,
          input: {
            taskId: row.id,
            taskTitle: row.title,
            change: kind,
            runAt: runAt === null ? null : runAt.toISOString(),
            pattern,
          },
        },
        {
          onApprovalRequested: async (tx, approvalId) => {
            const marked = await tx.scheduledTask.updateMany({
              where: {
                id: row.id,
                OR: [
                  { pendingApprovalId: null },
                  { pendingApproval: { is: { status: { not: 'pending' } } } },
                ],
              },
              data: { pendingApprovalId: approvalId },
            });
            if (marked.count === 0) throw taskConflict('approval_pending', row.status);
          },
        },
      );
      if (decided.outcome === 'pending_approval') {
        return { task: await view(row.id), pending: true };
      }
      meta = { selfApproved: decided.selfApproved, autopilot: decided.autopilot };
    }
    if (!(await applyChange(row, kind, runAt, pattern, at, meta))) {
      if (kind === 'run_now') {
        const current = await load(row.id);
        if (alreadyDue(current, now())) return { task: await oneView(current), pending: false };
      }
      return lostRace(row.id);
    }
    return { task: await view(row.id), pending: false };
  }

  /** Scheduled with a run queued for now or earlier: a run now would add nothing (double click). */
  function alreadyDue(row: TaskRow, at: Date): boolean {
    return (
      row.status === 'scheduled' &&
      row.queueJobId !== null &&
      row.nextRunAt !== null &&
      row.nextRunAt.getTime() <= at.getTime()
    );
  }

  const service: ScheduledTasks = {
    async list(input) {
      const db = getContext().db;
      const range =
        input.from === undefined && input.to === undefined
          ? undefined
          : {
              ...(input.from === undefined ? {} : { gte: new Date(input.from) }),
              ...(input.to === undefined ? {} : { lt: new Date(input.to) }),
            };
      const rows = await db.scheduledTask.findMany({
        where: {
          AND: [
            input.includeSystem === true ? {} : { hidden: false },
            input.module === undefined ? {} : { module: input.module },
            input.status === undefined ? {} : { status: input.status },
            input.createdBy === undefined ? {} : { createdByType: input.createdBy },
            // The next run, or the last run for a task with none left.
            range === undefined
              ? {}
              : { OR: [{ nextRunAt: range }, { nextRunAt: null, lastRunAt: range }] },
            input.cursor === undefined ? {} : afterCursor(input.cursor),
          ],
        },
        include: TASK_INCLUDE,
        orderBy: [{ nextRunAt: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }],
        take: input.limit + 1,
      });
      const page = rows.slice(0, input.limit);
      const last = page.at(-1);
      return {
        data: await toTaskViews(page),
        nextCursor: rows.length > input.limit && last !== undefined ? cursorOf(last) : null,
      };
    },

    get: view,

    pause: (taskId) => stop(taskId, 'pause'),
    cancel: (taskId) => stop(taskId, 'cancel'),

    async resume(taskId) {
      const row = await load(taskId);
      assertStatus(row, 'resume');
      const at = now();
      const { lifts } = await assertStartNotHeld(row.id, 'resume', at);
      const due = row.nextRunAt === null || row.nextRunAt.getTime() <= at.getTime();
      // The approved time passed while paused: running it now is a new time, so the approval
      // rules apply (a run now).
      if (due && needsApprovalRules(row)) return change(row, 'run_now', null, null);
      const runAt = due || row.nextRunAt === null ? at : row.nextRunAt;
      if (lifts) await authorizeRestart(row, runAt);
      const jobId = taskRunJobId(row.id);
      const changed = await getContext().db.$transaction(async (tx) => {
        const result = await tx.scheduledTask.updateMany({
          where: { id: row.id, status: 'paused' },
          data: { status: 'scheduled', nextRunAt: runAt, queueJobId: jobId },
        });
        if (result.count === 0) return false;
        await queueTaskRun(tx, row, runAt, jobId);
        if (lifts) await liftStoppedStart(tx, row.id);
        await recordActivity(
          'scheduled_task.resumed',
          { type: 'scheduled_task', id: row.id },
          null,
          {
            kind: row.kind,
            from: row.status,
            runAt: runAt.toISOString(),
            ...(lifts ? { holdLifted: 'start_stopped' } : {}),
          },
          tx,
        );
        return true;
      });
      if (!changed) return lostRace(taskId);
      return { task: await view(taskId), pending: false };
    },

    async reschedule(taskId, input) {
      const row = await load(taskId);
      assertStatus(row, 'reschedule');
      const runAt = new Date(input.runAt);
      const pattern = input.pattern ?? null;
      assertRescheduleInput(row, runAt, pattern, now());
      return change(row, 'reschedule', runAt, pattern);
    },

    async runNow(taskId) {
      const row = await load(taskId);
      assertStatus(row, 'run_now');
      // A second click while the first run is queued: the same run, nothing new (runs once).
      if (alreadyDue(row, now())) return { task: await oneView(row), pending: false };
      return change(row, 'run_now', null, null);
    },

    async retry(taskId) {
      const row = await load(taskId);
      assertStatus(row, 'retry');
      return change(row, 'retry', null, null);
    },
  };
  return service;
}
