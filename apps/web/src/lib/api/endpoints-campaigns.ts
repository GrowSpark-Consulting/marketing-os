/**
 * Campaign drafts, the wizard's steps and targeting search (contracts shared/campaign-drafts.ts;
 * D26). A draft lives only in Marketing OS: nothing here creates a campaign on Facebook.
 */
import {
  audienceEstimateSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  interestSearchResultSchema,
  locationSearchResultSchema,
  savedAudienceListSchema,
  type createCampaignDraftRequestSchema,
  type listCampaignDraftsQuerySchema,
  type saveAdSetStepRequestSchema,
  type saveCampaignStepRequestSchema,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken, type InputOf } from './client';

export type CreateCampaignDraftBody = InputOf<typeof createCampaignDraftRequestSchema>;
/** The body of PATCH …/steps/{step}, by step: only the fields that changed. */
export type CampaignStepBodies = {
  campaign: InputOf<typeof saveCampaignStepRequestSchema>;
  ad_set: InputOf<typeof saveAdSetStepRequestSchema>;
};
export type EditableStep = keyof CampaignStepBodies;
type ListQuery = {
  [K in keyof InputOf<typeof listCampaignDraftsQuerySchema>]?: string | number | undefined;
};

export function createCampaignsEndpoints(getToken: GetToken) {
  const drafts = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/campaign-drafts`;
  const draft = (businessId: string, draftId: string) =>
    `${drafts(businessId)}/${encodeURIComponent(draftId)}`;
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

  return {
    listDrafts: (businessId: string, query: ListQuery = {}, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: drafts(businessId),
        query,
        schema: campaignDraftListSchema,
        ...withSignal(signal),
      }),

    createDraft: (businessId: string, body: CreateCampaignDraftBody, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: drafts(businessId),
        body,
        idempotencyKey,
        schema: campaignDraftSchema,
      }),

    getDraft: (businessId: string, draftId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: draft(businessId, draftId),
        schema: campaignDraftSchema,
        ...withSignal(signal),
      }),

    /** Saves the fields given and answers with the whole draft, checked again. */
    saveStep: <S extends EditableStep>(
      businessId: string,
      draftId: string,
      step: S,
      body: CampaignStepBodies[S],
    ) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: `${draft(businessId, draftId)}/steps/${step}`,
        body,
        schema: campaignDraftSchema,
      }),

    deleteDraft: (businessId: string, draftId: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: draft(businessId, draftId),
        schema: undefined,
      }),

    searchLocations: (businessId: string, draftId: string, q: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${draft(businessId, draftId)}/targeting/locations`,
        query: { q },
        schema: locationSearchResultSchema,
        ...withSignal(signal),
      }),

    searchInterests: (businessId: string, draftId: string, q: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${draft(businessId, draftId)}/targeting/interests`,
        query: { q },
        schema: interestSearchResultSchema,
        ...withSignal(signal),
      }),

    listSavedAudiences: (businessId: string, draftId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${draft(businessId, draftId)}/targeting/saved-audiences`,
        schema: savedAudienceListSchema,
        ...withSignal(signal),
      }),

    /** How many people the saved step 2 could reach. */
    getAudienceEstimate: (businessId: string, draftId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${draft(businessId, draftId)}/audience-estimate`,
        schema: audienceEstimateSchema,
        ...withSignal(signal),
      }),
  };
}

export type CampaignsEndpoints = ReturnType<typeof createCampaignsEndpoints>;
