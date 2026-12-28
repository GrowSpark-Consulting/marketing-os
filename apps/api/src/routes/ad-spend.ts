/**
 * The monthly spend limit of an ad account (Week 3 plan day 18; V1 plan 9.7; D27). Contract:
 * packages/contracts/src/shared/ad-spend.ts.
 *
 *   GET …/connections/meta/ad-accounts/{adAccountId}/spend-limit   any member
 *   PUT …/connections/meta/ad-accounts/{adAccountId}/spend-limit   Owner, Admin (business.settings)
 */
import { adSpendLimitSchema, updateAdSpendLimitRequestSchema } from '@marketing-os/contracts';
import { isUuid, NotFoundError } from '@marketing-os/core';
import { getAdSpendLimit, setAdSpendLimit } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

type AdAccountParams = { adAccountId: string };

/** The asset ID from the URL; anything that is not an ID is simply not found. */
function idOf(req: { params: AdAccountParams }): string {
  if (!isUuid(req.params.adAccountId)) throw new NotFoundError();
  return req.params.adAccountId;
}

export function getAdSpendLimitHandler(deps: RouteDependencies): RequestHandler<AdAccountParams> {
  return async (req, res) => {
    sendJson(res, adSpendLimitSchema, await getAdSpendLimit(idOf(req), deps.now()));
  };
}

export function setAdSpendLimitHandler(deps: RouteDependencies): RequestHandler<AdAccountParams> {
  return async (req, res) => {
    const id = idOf(req);
    // Another business's ad account is 404 before the body is looked at (rule 4).
    await getAdSpendLimit(id, deps.now());
    const input = parseInput(updateAdSpendLimitRequestSchema, req.body);
    sendJson(res, adSpendLimitSchema, await setAdSpendLimit(id, input, deps.now()));
  };
}
