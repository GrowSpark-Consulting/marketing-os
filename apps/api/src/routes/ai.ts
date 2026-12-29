/**
 * AI usage, estimates, the heavy-task notice choices and the AI test (Week 1 plan day 5; V1 plan
 * 9.8; contracts shared/ai.ts). Users see credits only: never tokens, models or our cost.
 *
 * GET    …/ai/usage            any member
 * POST   …/ai/estimate         any member (no side effects)
 * GET    …/ai/reminders        any member (their own choices)
 * PUT    …/ai/reminders/{task} drafts.write: "don't remind me for this task"
 * DELETE …/ai/reminders/{task} drafts.write: remind me again
 * GET    …/ai/pause            any member (week 6, D41)
 * PUT    …/ai/pause            ai.pause (Owner): stop or start all AI of this business
 * POST   …/ai/test             business.settings (Owner, Admin): one short generation through the
 *                              action gateway (test.ai_generation, day 6) → 202 { jobId }
 */
import {
  aiEstimateRequestSchema,
  aiEstimateSchema,
  aiPauseSchema,
  aiReminderListSchema,
  aiTaskNameSchema,
  aiTestRequestSchema,
  aiTestResponseSchema,
  aiUsageSchema,
  updateAiPauseRequestSchema,
} from '@marketing-os/contracts';
import { getAiPause, setAiPause } from '@marketing-os/gateway';
import type { Request, RequestHandler } from 'express';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import type { RouteDependencies } from './deps.js';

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

export function getAiPauseHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, aiPauseSchema, await getAiPause(deps));
  };
}

export function updateAiPauseHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const { paused } = parseInput(updateAiPauseRequestSchema, req.body);
    sendJson(res, aiPauseSchema, await setAiPause(deps, paused));
  };
}

export function aiTestHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    // An empty body is allowed ({}).
    const input = parseInput(aiTestRequestSchema, req.body ?? {});
    // The gateway admits the work (allowance, confirmation, rate limit), queues it through the
    // outbox and logs it. The AI test is not approval-class, so it is always queued.
    const result = await deps.gateway.execute({
      type: 'test.ai_generation',
      input: input.confirmed === undefined ? {} : { confirmed: input.confirmed },
    });
    if (result.outcome !== 'queued') throw new Error('The AI test must never wait for approval.');
    sendJson(res, aiTestResponseSchema, { jobId: result.jobId }, 202);
  };
}
