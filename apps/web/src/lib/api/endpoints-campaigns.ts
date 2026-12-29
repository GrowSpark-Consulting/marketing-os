/**
 * Campaign drafts, the wizard's steps and targeting search (contracts shared/campaign-drafts.ts;
 * D26), its AI help and checklist (campaign-ad-steps.ts, campaign-checklist.ts; D28), and submitted
 * campaigns (campaigns.ts; D29, and D30 once they ran). A draft lives only in Marketing OS; what a submitted campaign made on
 * Facebook is the server's work, which its status tells.
 */
import {
  adCopySchema,
  adPolicyCheckSchema,
  adVideoThumbnailListSchema,
  audienceEstimateSchema,
  audienceSuggestionsSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  campaignListSchema,
  campaignSchema,
  interestSearchResultSchema,
  locationSearchResultSchema,
  pauseAllCampaignsResponseSchema,
  savedAudienceListSchema,
  scheduledTaskSchema,
  type createCampaignDraftRequestSchema,
  type listCampaignDraftsQuerySchema,
  type listCampaignsQuerySchema,
  type saveAdSetStepRequestSchema,
  type saveAdStepRequestSchema,
  type saveCampaignStepRequestSchema,
  type saveLeadCollectionStepRequestSchema,
  type submitCampaignDraftServerSchema,
  type updateCampaignBudgetRequestSchema,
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
/** With `version`: the server refuses a submit without it. */
export type SubmitCampaignBody = InputOf<typeof submitCampaignDraftServerSchema>;
export type CampaignBudgetBody = InputOf<typeof updateCampaignBudgetRequestSchema>;
/** Days (`2027-01-14`) in the ad account's timezone, both included: which days the numbers count. */
export type ResultDays = { from?: string | undefined; to?: string | undefined };
type ListQuery = {
  [K in keyof InputOf<typeof listCampaignDraftsQuerySchema>]?: string | number | undefined;
};
type CampaignListQuery = {
  [K in keyof InputOf<typeof listCampaignsQuerySchema>]?: string | number | undefined;
};

export function createCampaignsEndpoints(getToken: GetToken) {
  const drafts = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/campaign-drafts`;
  const draft = (businessId: string, draftId: string) =>
    `${drafts(businessId)}/${encodeURIComponent(draftId)}`;
  const campaigns = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/campaigns`;
  const campaign = (businessId: string, campaignId: string) =>
    `${campaigns(businessId)}/${encodeURIComponent(campaignId)}`;
  const task = (businessId: string, taskId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/scheduled-tasks/${encodeURIComponent(taskId)}`;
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

    /** Facebook's pictures of the draft's video: show them at once, their addresses expire. */
    listVideoThumbnails: (businessId: string, draftId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        path: `${draft(businessId, draftId)}/video-thumbnails`,
        method: 'GET',
        schema: adVideoThumbnailListSchema,
        ...withSignal(signal),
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

    /** Checks everything once more (up to about 10 seconds) and answers with the campaign. */
    submitDraft: (businessId: string, draftId: string, body: SubmitCampaignBody, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${draft(businessId, draftId)}/submit`,
        body,
        idempotencyKey: key,
        schema: campaignSchema,
      }),

    // Submitted campaigns, newest first.

    listCampaigns: (businessId: string, query: CampaignListQuery = {}, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: campaigns(businessId),
        query,
        schema: campaignListSchema,
        ...withSignal(signal),
      }),

    getCampaign: (
      businessId: string,
      campaignId: string,
      signal?: AbortSignal,
      days: ResultDays = {},
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: campaign(businessId, campaignId),
        query: days,
        schema: campaignSchema,
        ...withSignal(signal),
      }),

    /** Goes on from the step where it stopped. */
    retryCampaign: (businessId: string, campaignId: string, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${campaign(businessId, campaignId)}/retry`,
        idempotencyKey: key,
        schema: campaignSchema,
      }),

    /** Deletes what was made on Facebook; the draft opens again. */
    deleteCreated: (businessId: string, campaignId: string, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${campaign(businessId, campaignId)}/delete-created`,
        idempotencyKey: key,
        schema: campaignSchema,
      }),

    /** Looks again for a payment method; when there is one, the publish goes on. */
    recheckPayment: (businessId: string, campaignId: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${campaign(businessId, campaignId)}/recheck-payment`,
        schema: campaignSchema,
      }),

    // A campaign that ran. Facebook is asked in the background: `change` in the answer says how it goes.

    pauseCampaign: (businessId: string, campaignId: string, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${campaign(businessId, campaignId)}/pause`,
        idempotencyKey: key,
        schema: campaignSchema,
      }),

    resumeCampaign: (businessId: string, campaignId: string, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${campaign(businessId, campaignId)}/resume`,
        idempotencyKey: key,
        schema: campaignSchema,
      }),

    setBudget: (businessId: string, campaignId: string, body: CampaignBudgetBody, key: string) =>
      apiRequest(getToken, {
        method: 'PUT',
        path: `${campaign(businessId, campaignId)}/budget`,
        body,
        idempotencyKey: key,
        schema: campaignSchema,
      }),

    /** Everything that runs, is being published or waits for its start, in every ad account. */
    pauseAll: (businessId: string, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${campaigns(businessId)}/pause-all`,
        body: {},
        idempotencyKey: key,
        schema: pauseAllCampaignsResponseSchema,
      }),

    // The start of a scheduled campaign is a scheduled task (contracts shared/scheduled-tasks.ts).

    getStart: (businessId: string, taskId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: task(businessId, taskId),
        schema: scheduledTaskSchema,
        ...withSignal(signal),
      }),

    resumeStart: (businessId: string, taskId: string, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${task(businessId, taskId)}/resume`,
        idempotencyKey: key,
        schema: scheduledTaskSchema,
      }),
  };
}

export type CampaignsEndpoints = ReturnType<typeof createCampaignsEndpoints>;
