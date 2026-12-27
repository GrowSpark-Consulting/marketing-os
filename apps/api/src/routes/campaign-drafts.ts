/**
 * The campaign wizard's drafts, steps 1 and 2, and the targeting search (Week 3 plan day 17; V1 plan
 * 3.1; D26). Contract: packages/contracts/src/shared/campaign-drafts.ts. The work is in the gateway's
 * CampaignDrafts service; these handlers validate input and shape output (rule 10).
 *
 *   GET    …/campaign-drafts                                      any member
 *   POST   …/campaign-drafts                                      Owner, Admin, Editor (drafts.write) → 201
 *   GET    …/campaign-drafts/{draftId}                            any member
 *   PATCH  …/campaign-drafts/{draftId}/steps/{step}               drafts.write
 *   DELETE …/campaign-drafts/{draftId}                            drafts.write → 204
 *   GET    …/campaign-drafts/{draftId}/targeting/locations        drafts.write
 *   GET    …/campaign-drafts/{draftId}/targeting/interests        drafts.write
 *   GET    …/campaign-drafts/{draftId}/targeting/saved-audiences  drafts.write
 *   GET    …/campaign-drafts/{draftId}/audience-estimate          drafts.write
 *
 * A draft that is not this business's is 404 before its query or body is looked at (rule 4).
 */
import {
  audienceEstimateSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  campaignStepSchema,
  createCampaignDraftRequestSchema,
  interestSearchResultSchema,
  listCampaignDraftsQuerySchema,
  locationSearchResultSchema,
  saveAdSetStepRequestSchema,
  saveCampaignStepRequestSchema,
  savedAudienceListSchema,
  searchInterestsQuerySchema,
  searchLocationsQuerySchema,
} from '@marketing-os/contracts';
import { isUuid, NotFoundError } from '@marketing-os/core';
import { createCampaignDrafts, type CampaignDrafts } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

type DraftParams = { draftId: string };
type StepParams = { draftId: string; step: string };

export interface CampaignDraftHandlers {
  list: RequestHandler;
  create: RequestHandler;
  get: RequestHandler<DraftParams>;
  saveStep: RequestHandler<StepParams>;
  remove: RequestHandler<DraftParams>;
  searchLocations: RequestHandler<DraftParams>;
  searchInterests: RequestHandler<DraftParams>;
  savedAudiences: RequestHandler<DraftParams>;
  estimate: RequestHandler<DraftParams>;
}

/** The draft's ID from the URL; anything that is not an ID is simply not found. */
function draftIdOf(req: { params: DraftParams }): string {
  if (!isUuid(req.params.draftId)) throw new NotFoundError();
  return req.params.draftId;
}

export function campaignDraftHandlers(deps: RouteDependencies): CampaignDraftHandlers {
  // Without the Meta connection service: drafts still work; what needs Meta answers 503.
  const service: CampaignDrafts =
    deps.campaignDrafts ?? createCampaignDrafts({ connections: null, now: deps.now });
  return {
    list: async (req, res) => {
      const query = parseInput(listCampaignDraftsQuerySchema, req.query);
      sendJson(res, campaignDraftListSchema, await service.list(query));
    },
    create: async (req, res) => {
      const input = parseInput(createCampaignDraftRequestSchema, req.body);
      sendJson(res, campaignDraftSchema, await service.create(input), 201);
    },
    get: async (req, res) => {
      sendJson(res, campaignDraftSchema, await service.get(draftIdOf(req)));
    },
    saveStep: async (req, res) => {
      const draftId = draftIdOf(req);
      const step = campaignStepSchema.safeParse(req.params.step);
      if (!step.success) throw new NotFoundError();
      await service.assertStepOpen(draftId, step.data);
      const draft = await service.saveStep(
        draftId,
        step.data === 'campaign'
          ? { step: 'campaign', input: parseInput(saveCampaignStepRequestSchema, req.body) }
          : { step: 'ad_set', input: parseInput(saveAdSetStepRequestSchema, req.body) },
      );
      sendJson(res, campaignDraftSchema, draft);
    },
    remove: async (req, res) => {
      await service.remove(draftIdOf(req));
      res.status(204).end();
    },
    searchLocations: async (req, res) => {
      const draftId = draftIdOf(req);
      await service.assertExists(draftId);
      const query = parseInput(searchLocationsQuerySchema, req.query);
      sendJson(res, locationSearchResultSchema, await service.searchLocations(draftId, query));
    },
    searchInterests: async (req, res) => {
      const draftId = draftIdOf(req);
      await service.assertExists(draftId);
      const { q } = parseInput(searchInterestsQuerySchema, req.query);
      sendJson(res, interestSearchResultSchema, await service.searchInterests(draftId, q));
    },
    savedAudiences: async (req, res) => {
      sendJson(res, savedAudienceListSchema, await service.savedAudiences(draftIdOf(req)));
    },
    estimate: async (req, res) => {
      sendJson(res, audienceEstimateSchema, await service.estimate(draftIdOf(req)));
    },
  };
}
