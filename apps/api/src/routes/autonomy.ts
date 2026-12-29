/**
 * The autonomy level, this business's approval limits and the rules (V1 plan 9.7; D39). Contract:
 * packages/contracts/src/shared/approval-policy.ts.
 *
 *   GET   …/autonomy   any member
 *   PATCH …/autonomy   Owner, Admin (business.settings)
 */
import { autonomySchema, updateAutonomyRequestSchema } from '@marketing-os/contracts';
import { getAutonomy, updateAutonomy } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

export function getAutonomyHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, autonomySchema, await getAutonomy(deps.platform));
  };
}

export function updateAutonomyHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(updateAutonomyRequestSchema, req.body);
    sendJson(res, autonomySchema, await updateAutonomy(deps.platform, input));
  };
}
