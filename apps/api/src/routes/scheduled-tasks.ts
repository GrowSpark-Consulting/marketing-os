/**
 * The scheduled-task registry API (V1 plan 3.7, Module 6; Week 2 plan day 8, built on day 15).
 * Contract: packages/contracts/src/shared/scheduled-tasks.ts. The service is in packages/gateway
 * (scheduled-tasks/registry.ts); these handlers parse input and shape responses (rule 10).
 *
 * GET  …/scheduled-tasks, …/scheduled-tasks/{taskId}                         any member
 * POST …/{taskId}/pause|resume|reschedule|cancel|run-now|retry               drafts.write
 *      (Owner, Admin, Editor); 200 with the task, or 202 when the change waits for approval.
 */
import {
  listScheduledTasksQuerySchema,
  rescheduleTaskRequestSchema,
  scheduledTaskListSchema,
  scheduledTaskSchema,
} from '@marketing-os/contracts';
import { createScheduledTasks, type TaskActionResult } from '@marketing-os/gateway';
import type { RequestHandler, Response } from 'express';
import { z } from 'zod';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

type TaskParams = { taskId: string };

/** No body is needed on pause, resume, cancel, run now and retry; an empty object is accepted. */
const EMPTY = z.strictObject({});

function sendResult(res: Response, result: TaskActionResult): void {
  sendJson(res, scheduledTaskSchema, result.task, result.pending ? 202 : 200);
}

export interface ScheduledTaskHandlers {
  list: RequestHandler;
  get: RequestHandler<TaskParams>;
  pause: RequestHandler<TaskParams>;
  resume: RequestHandler<TaskParams>;
  reschedule: RequestHandler<TaskParams>;
  cancel: RequestHandler<TaskParams>;
  runNow: RequestHandler<TaskParams>;
  retry: RequestHandler<TaskParams>;
}

export function scheduledTaskHandlers(deps: RouteDependencies): ScheduledTaskHandlers {
  const tasks = createScheduledTasks({ gateway: deps.gateway, now: deps.now });

  const list: RequestHandler = async (req, res) => {
    const query = parseInput(listScheduledTasksQuerySchema, req.query);
    sendJson(res, scheduledTaskListSchema, await tasks.list(query));
  };

  const get: RequestHandler<TaskParams> = async (req, res) => {
    sendJson(res, scheduledTaskSchema, await tasks.get(req.params.taskId));
  };

  const pause: RequestHandler<TaskParams> = async (req, res) => {
    parseInput(EMPTY, req.body ?? {});
    sendJson(res, scheduledTaskSchema, await tasks.pause(req.params.taskId));
  };

  const cancel: RequestHandler<TaskParams> = async (req, res) => {
    parseInput(EMPTY, req.body ?? {});
    sendJson(res, scheduledTaskSchema, await tasks.cancel(req.params.taskId));
  };

  const resume: RequestHandler<TaskParams> = async (req, res) => {
    parseInput(EMPTY, req.body ?? {});
    sendResult(res, await tasks.resume(req.params.taskId));
  };

  const reschedule: RequestHandler<TaskParams> = async (req, res) => {
    const body = parseInput(rescheduleTaskRequestSchema, req.body);
    sendResult(res, await tasks.reschedule(req.params.taskId, body));
  };

  const runNow: RequestHandler<TaskParams> = async (req, res) => {
    parseInput(EMPTY, req.body ?? {});
    sendResult(res, await tasks.runNow(req.params.taskId));
  };

  const retry: RequestHandler<TaskParams> = async (req, res) => {
    parseInput(EMPTY, req.body ?? {});
    sendResult(res, await tasks.retry(req.params.taskId));
  };

  return { list, get, pause, resume, reschedule, cancel, runNow, retry };
}
