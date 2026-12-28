/**
 * Submitting a campaign draft and following its campaign (Week 3 plan day 19; V1 plan 3.1, 9.7; D29).
 * Contract: packages/contracts/src/shared/campaigns.ts. The work is in the gateway's Campaigns service;
 * these handlers validate input and shape output (rule 10). Nothing is created on Meta in a request.
 *
 *   POST …/campaign-drafts/{draftId}/submit         Owner, Admin, Editor (drafts.write) → 202
 *   GET  …/campaigns                                any member; day 20: with numbers, `from` and `to`
 *   GET  …/campaigns/{campaignId}                   any member
 *   POST …/campaigns/{campaignId}/retry             drafts.write → 202
 *   POST …/campaigns/{campaignId}/delete-created    drafts.write → 202
 *   POST …/campaigns/{campaignId}/recheck-payment   drafts.write
 * Day 20 (D30), after it is switched on:
 *   POST …/campaigns/{campaignId}/pause             drafts.write → 202
 *   POST …/campaigns/{campaignId}/resume            drafts.write → 202
 *   PUT  …/campaigns/{campaignId}/budget            drafts.write → 202
 *   POST …/campaigns/pause-all                      Owner, Admin (approvals.decide) → 202
 */
import {
  campaignListSchema,
  campaignSchema,
  getCampaignQuerySchema,
  listCampaignsQuerySchema,
  pauseAllCampaignsRequestSchema,
  pauseAllCampaignsResponseSchema,
  submitCampaignDraftRequestSchema,
  updateCampaignBudgetRequestSchema,
} from '@marketing-os/contracts';
import { isUuid, NotFoundError } from '@marketing-os/core';
import { createCampaignDrafts, createCampaigns } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

type CampaignParams = { campaignId: string };

export interface CampaignHandlers {
  submit: RequestHandler<{ draftId: string }>;
  list: RequestHandler;
  get: RequestHandler<CampaignParams>;
  retry: RequestHandler<CampaignParams>;
  deleteCreated: RequestHandler<CampaignParams>;
  recheckPayment: RequestHandler<CampaignParams>;
  pause: RequestHandler<CampaignParams>;
  resume: RequestHandler<CampaignParams>;
  setBudget: RequestHandler<CampaignParams>;
  pauseAll: RequestHandler;
}

/** Anything that is not an ID is simply not found. */
function idOf(value: string): string {
  if (!isUuid(value)) throw new NotFoundError();
  return value;
}

export function campaignHandlers(deps: RouteDependencies): CampaignHandlers {
  const service = createCampaigns({
    gateway: deps.gateway,
    drafts: deps.campaignDrafts ?? createCampaignDrafts({ connections: null, now: deps.now }),
    connections: deps.metaConnections ?? null,
    now: deps.now,
  });
  return {
    submit: async (req, res) => {
      const draftId = idOf(req.params.draftId);
      await service.assertDraftExists(draftId);
      const input = parseInput(submitCampaignDraftRequestSchema, req.body ?? {});
      sendJson(res, campaignSchema, await service.submit(draftId, input), 202);
    },
    list: async (req, res) => {
      const query = parseInput(listCampaignsQuerySchema, req.query);
      sendJson(res, campaignListSchema, await service.list(query));
    },
    get: async (req, res) => {
      const campaignId = idOf(req.params.campaignId);
      await service.assertExists(campaignId);
      const days = parseInput(getCampaignQuerySchema, req.query);
      sendJson(res, campaignSchema, await service.get(campaignId, days));
    },
    retry: async (req, res) => {
      sendJson(res, campaignSchema, await service.retry(idOf(req.params.campaignId)), 202);
    },
    deleteCreated: async (req, res) => {
      sendJson(res, campaignSchema, await service.deleteCreated(idOf(req.params.campaignId)), 202);
    },
    recheckPayment: async (req, res) => {
      sendJson(res, campaignSchema, await service.recheckPayment(idOf(req.params.campaignId)));
    },
    pause: async (req, res) => {
      sendJson(res, campaignSchema, await service.pause(idOf(req.params.campaignId)), 202);
    },
    resume: async (req, res) => {
      sendJson(res, campaignSchema, await service.resume(idOf(req.params.campaignId)), 202);
    },
    setBudget: async (req, res) => {
      const campaignId = idOf(req.params.campaignId);
      await service.assertExists(campaignId);
      const input = parseInput(updateCampaignBudgetRequestSchema, req.body);
      sendJson(res, campaignSchema, await service.setBudget(campaignId, input), 202);
    },
    pauseAll: async (req, res) => {
      const input = parseInput(pauseAllCampaignsRequestSchema, req.body ?? {});
      const result = await service.pauseAll(input.adAccountExternalId ?? null);
      sendJson(res, pauseAllCampaignsResponseSchema, result, 202);
    },
  };
}
