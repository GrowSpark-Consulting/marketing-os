/**
 * Campaign drafts, the wizard's steps and targeting search (contracts shared/campaign-drafts.ts;
 * D26), its AI help and checklist (campaign-ad-steps.ts, campaign-checklist.ts; D28). A draft lives
 * only in Marketing OS: nothing here creates a campaign on Facebook.
 */
import {
  adCopySchema,
  adPolicyCheckSchema,
  audienceEstimateSchema,
  audienceSuggestionsSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  interestSearchResultSchema,
  locationSearchResultSchema,
  savedAudienceListSchema,
  type createCampaignDraftRequestSchema,
  type listCampaignDraftsQuerySchema,
  type saveAdSetStepRequestSchema,
  type saveAdStepRequestSchema,
  type saveCampaignStepRequestSchema,
  type saveLeadCollectionStepRequestSchema,
  type writeAdCopyRequestSchema,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken, type InputOf } from './client';

export type CreateCampaignDraftBody = InputOf<typeof createCampaignDraftRequestSchema>;
/** The body of PATCH …/steps/{step}, by step: only the fields that changed. */
export type CampaignStepBodies = {
  campaign: InputOf<typeof saveCampaignStepRequestSchema>;
  ad_set: InputOf<typeof saveAdSetStepRequestSchema>;
  ad: InputOf<typeof saveAdStepRequestSchema>;
  lead_collection: InputOf<typeof saveLeadCollectionStepRequestSchema>;
};
export type EditableStep = keyof CampaignStepBodies;
export type WriteAdCopyBody = InputOf<typeof writeAdCopyRequestSchema>;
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

    // AI help: nothing is saved until the person chooses. One key per click, so a repeat costs nothing.

    /** Three ad texts from the accepted Business Brain. */
    writeAdCopy: (businessId: string, draftId: string, body: WriteAdCopyBody, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${draft(businessId, draftId)}/ad-copy`,
        body,
        idempotencyKey: key,
        schema: adCopySchema,
      }),

    /** Up to three audiences; `apply` is the body of saveStep('ad_set'), unchanged. */
    suggestAudiences: (businessId: string, draftId: string, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${draft(businessId, draftId)}/audience-suggestions`,
        idempotencyKey: key,
        schema: audienceSuggestionsSchema,
      }),

    /** Looks at the SAVED texts; the result is kept on the draft until they change. */
    checkPolicy: (businessId: string, draftId: string, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${draft(businessId, draftId)}/policy-check`,
        idempotencyKey: key,
        schema: adPolicyCheckSchema,
      }),

    /** "Check again": opens the landing page once more and answers with the draft. */
    recheck: (businessId: string, draftId: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${draft(businessId, draftId)}/checklist`,
        schema: campaignDraftSchema,
      }),
  };
}

export type CampaignsEndpoints = ReturnType<typeof createCampaignsEndpoints>;
