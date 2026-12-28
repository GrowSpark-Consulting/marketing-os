/**
 * The campaign wizard's drafts, steps 1 to 4, the targeting search and the AI help (Week 3 plan days 17
 * and 18; V1 plan 3.1, 3.9; D26, D28). Contract: packages/contracts/src/shared/campaign-drafts.ts and
 * campaign-ad-steps.ts. The work is in the gateway's CampaignDrafts and CampaignAi services; these
 * handlers validate input and shape output (rule 10).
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
 *   POST   …/campaign-drafts/{draftId}/checklist                  drafts.write
 *   GET    …/campaign-drafts/{draftId}/video-thumbnails           drafts.write
 *   POST   …/campaign-drafts/{draftId}/ad-copy                    drafts.write
 *   POST   …/campaign-drafts/{draftId}/audience-suggestions       drafts.write
 *   POST   …/campaign-drafts/{draftId}/policy-check               drafts.write
 *
 * A draft that is not this business's is 404 before its query or body is looked at (rule 4).
 */
import {
  adCopySchema,
  adPolicyCheckSchema,
  adVideoThumbnailListSchema,
  audienceEstimateSchema,
  audienceSuggestionsSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  campaignStepSchema,
  createCampaignDraftRequestSchema,
  interestSearchResultSchema,
  listCampaignDraftsQuerySchema,
  locationSearchResultSchema,
  saveAdSetStepRequestSchema,
  saveAdStepRequestSchema,
  saveCampaignStepRequestSchema,
  savedAudienceListSchema,
  saveLeadCollectionStepRequestSchema,
  searchInterestsQuerySchema,
  searchLocationsQuerySchema,
  writeAdCopyRequestSchema,
  type CampaignStep,
} from '@marketing-os/contracts';
import { isUuid, NotFoundError } from '@marketing-os/core';
import {
  createCampaignAi,
  createCampaignDrafts,
  type CampaignDrafts,
  type CampaignStepSave,
} from '@marketing-os/gateway';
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
  recheck: RequestHandler<DraftParams>;
  videoThumbnails: RequestHandler<DraftParams>;
  writeAdCopy: RequestHandler<DraftParams>;
  suggestAudiences: RequestHandler<DraftParams>;
  checkPolicy: RequestHandler<DraftParams>;
}

/** The step's own input; the step is one that can be saved (`assertStepOpen`). */
function stepSaveOf(step: CampaignStep, body: unknown): CampaignStepSave {
  switch (step) {
    case 'campaign':
      return { step, input: parseInput(saveCampaignStepRequestSchema, body) };
    case 'ad_set':
      return { step, input: parseInput(saveAdSetStepRequestSchema, body) };
    case 'ad':
      return { step, input: parseInput(saveAdStepRequestSchema, body) };
    case 'lead_collection':
      return { step, input: parseInput(saveLeadCollectionStepRequestSchema, body) };
    default:
      throw new NotFoundError();
  }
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
  const campaignAi = createCampaignAi({ ai: deps.ai, drafts: service, now: deps.now });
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
      const draft = await service.saveStep(draftId, stepSaveOf(step.data, req.body));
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
    recheck: async (req, res) => {
      sendJson(res, campaignDraftSchema, await service.recheck(draftIdOf(req)));
    },
    videoThumbnails: async (req, res) => {
      const list = await service.videoThumbnails(draftIdOf(req));
      sendJson(res, adVideoThumbnailListSchema, list);
    },
    writeAdCopy: async (req, res) => {
      const draftId = draftIdOf(req);
      await service.assertStepOpen(draftId, 'ad');
      const input = parseInput(writeAdCopyRequestSchema, req.body ?? {});
      sendJson(res, adCopySchema, await campaignAi.writeAdCopy(draftId, input));
    },
    suggestAudiences: async (req, res) => {
      sendJson(res, audienceSuggestionsSchema, await campaignAi.suggestAudiences(draftIdOf(req)));
    },
    checkPolicy: async (req, res) => {
      sendJson(res, adPolicyCheckSchema, await campaignAi.checkPolicy(draftIdOf(req)));
    },
  };
}
