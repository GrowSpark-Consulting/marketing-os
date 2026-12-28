/**
 * The Meta Ads dashboard and "Explain" (Week 3 plan day 21; V1 plan 3.1, 3.9; D31).
 * Contract: packages/contracts/src/shared/meta-dashboard.ts. Only from our own tables, never from Meta.
 *
 *   GET  …/meta/dashboard            any member
 *   POST …/meta/dashboard/explain    Owner, Admin, Editor (drafts.write): uses AI credits
 */
import {
  explainMetaMetricRequestSchema,
  metaDashboardQuerySchema,
  metaDashboardSchema,
  metaMetricExplanationSchema,
} from '@marketing-os/contracts';
import { createMetaExplain, readMetaDashboard } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

export function metaDashboardHandlers(deps: RouteDependencies): {
  read: RequestHandler;
  explain: RequestHandler;
} {
  const explain = createMetaExplain({ ai: deps.ai, now: deps.now });
  return {
    read: async (req, res) => {
      const query = parseInput(metaDashboardQuerySchema, req.query);
      sendJson(res, metaDashboardSchema, await readMetaDashboard(query, deps.now()));
    },
    explain: async (req, res) => {
      const input = parseInput(explainMetaMetricRequestSchema, req.body);
      sendJson(res, metaMetricExplanationSchema, await explain(input));
    },
  };
}
