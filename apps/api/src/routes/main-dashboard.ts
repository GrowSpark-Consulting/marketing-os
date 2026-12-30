/**
 * The main dashboard (V1 plan 3.5, 3.6; Week 8; D46). Contract: packages/contracts/src/shared/main-dashboard.ts. Only from our
 * own tables: opening it never calls Meta or the AI.
 *
 *   GET  …/dashboard            any member
 *   GET  …/dashboard/actions    any member
 *   POST …/dashboard/explain    Owner, Admin, Editor (drafts.write): uses AI credits
 */
import {
  dashboardActionsSchema,
  dashboardExplanationSchema,
  explainDashboardRequestSchema,
  MAIN_DASHBOARD_LIMITS,
  mainDashboardQuerySchema,
  mainDashboardSchema,
  type DashboardActions,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import {
  createDashboardExplain,
  createMetricsRollups,
  readMainDashboard,
  readSmartSteps,
} from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import { readActivity } from './activity.js';
import type { RouteDependencies } from './deps.js';

/** The approvals are shown above the alerts already. */
const NOT_ALERTS = ['approval.requested', 'broadcast.waiting'];

export function mainDashboardHandlers(deps: RouteDependencies): {
  read: RequestHandler;
  actions: RequestHandler;
  explain: RequestHandler;
} {
  const rollups = createMetricsRollups({ store: deps.metricsRollup, now: deps.now });
  const explain = createDashboardExplain({ ai: deps.ai, refresh: rollups.refresh, now: deps.now });
  return {
    read: async (req, res) => {
      const query = parseInput(mainDashboardQuerySchema, req.query);
      await rollups.refresh();
      sendJson(res, mainDashboardSchema, await readMainDashboard(query, deps.now()));
    },
    actions: async (_req, res) => {
      sendJson(res, dashboardActionsSchema, await readActions(deps));
    },
    explain: async (req, res) => {
      const input = parseInput(explainDashboardRequestSchema, req.body);
      sendJson(res, dashboardExplanationSchema, await explain(input));
    },
  };
}

async function readActions(deps: RouteDependencies): Promise<DashboardActions> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  const { approvalsMax, alertsMax, activityMax } = MAIN_DASHBOARD_LIMITS;
  const pending = { status: 'pending' } as const;
  const [waiting, approvals, alerts, activity, usage] = await Promise.all([
    ctx.db.approval.count({ where: pending }),
    ctx.db.approval.findMany({
      where: pending,
      orderBy: { id: 'desc' },
      take: approvalsMax,
      select: { id: true, title: true, expiresAt: true },
    }),
    deps.notifications.list({ unread: true, limit: alertsMax, exceptTypes: NOT_ALERTS }),
    readActivity({}, activityMax),
    deps.ai.usage(),
  ]);
  return {
    nextSteps: await readSmartSteps(deps.now(), usage),
    approvals: {
      pending: waiting,
      items: approvals.map(({ id, title, expiresAt }) => ({
        id,
        title,
        expiresAt: expiresAt.toISOString(),
        link: `/b/${businessId}/approvals?approvalId=${id}`,
      })),
    },
    alerts: alerts.data,
    activity: activity.data,
    ai: {
      creditsUsed: usage.creditsUsed,
      allowanceCredits: usage.allowanceCredits,
      percentUsed: usage.percentUsed,
      level: usage.level,
      paused: usage.aiPaused || usage.aiPausedByOwner === true,
    },
  };
}
