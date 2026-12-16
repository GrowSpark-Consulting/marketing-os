/**
 * AI usage, estimates, the heavy-task notice choices and the AI test (Week 1 plan day 5; V1 plan
 * 9.8; contracts shared/ai.ts). Users see credits only: never tokens, models or our cost.
 *
 * GET    …/ai/usage            any member
 * POST   …/ai/estimate         any member (no side effects)
 * GET    …/ai/reminders        any member (their own choices)
 * PUT    …/ai/reminders/{task} drafts.write: "don't remind me for this task"
 * DELETE …/ai/reminders/{task} drafts.write: remind me again
 * POST   …/ai/test             business.settings (Owner, Admin): queues one short generation → 202
 */
import {
  aiEstimateRequestSchema,
  aiEstimateSchema,
  aiReminderListSchema,
  aiTaskNameSchema,
  aiTestRequestSchema,
  aiTestResponseSchema,
  aiUsageSchema,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import { addJob, aiTestJob } from '@marketing-os/queue';
import type { Request, RequestHandler } from 'express';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import type { RouteDependencies } from './deps.js';

export const AI_TEST_TASK = 'ai.test';

function taskParam(req: Request<{ task: string }>): string {
  return parseInput(aiTaskNameSchema, req.params.task);
}

export function getAiUsageHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, aiUsageSchema, await deps.ai.usage());
  };
}

export function estimateAiHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(aiEstimateRequestSchema, req.body);
    sendJson(res, aiEstimateSchema, await deps.ai.estimate(input.task, input.units));
  };
}

export function listAiRemindersHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, aiReminderListSchema, await deps.ai.listReminders());
  };
}

export function muteAiReminderHandler(deps: RouteDependencies): RequestHandler<{ task: string }> {
  return async (req, res) => {
    await deps.ai.muteReminder(taskParam(req));
    sendNoContent(res);
  };
}

export function unmuteAiReminderHandler(deps: RouteDependencies): RequestHandler<{ task: string }> {
  return async (req, res) => {
    await deps.ai.unmuteReminder(taskParam(req));
    sendNoContent(res);
  };
}

export function aiTestHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    // An empty body is allowed ({}).
    const input = parseInput(aiTestRequestSchema, req.body ?? {});
    await deps.ai.admit({ task: AI_TEST_TASK, confirmed: input.confirmed === true });
    const ctx = getContext();
    const { jobId } = await addJob(deps.queues, aiTestJob, {
      businessId: ctx.requireBusinessId(),
      correlationId: ctx.correlationId,
      ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
    });
    sendJson(res, aiTestResponseSchema, { jobId }, 202);
  };
}
