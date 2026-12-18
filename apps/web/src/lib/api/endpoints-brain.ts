/**
 * Business Brain routes (contracts shared/brain.ts and shared/brain-sources.ts; D17). One function
 * per route; request bodies use the contract's input types and every response is checked against
 * the contract's schema.
 */
import {
  brainAudienceListSchema,
  brainAudienceSchema,
  brainCompletenessSchema,
  brainDraftDecisionResultSchema,
  brainOfferListSchema,
  brainOfferSchema,
  brainSchema,
  brainServiceListSchema,
  brainServiceSchema,
  brainWriteResponseSchema,
  brochureSchema,
  confirmFoundItemsResultSchema,
  type createBrainAudienceRequestSchema,
  type createBrainOfferRequestSchema,
  type createBrainServiceRequestSchema,
  createBrochureResponseSchema,
  foundItemsSchema,
  type BrainDraftDecisionRequest,
  type BrainFieldKey,
  type BrainWriteRequest,
  type ConfirmFoundItemsRequest,
  type UpdateBrainRequest,
  type UploadRequest,
  type updateBrainAudienceRequestSchema,
  type updateBrainOfferRequestSchema,
  type updateBrainServiceRequestSchema,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken, type InputOf, type OutputOf } from './client';

const brainPath = (businessId: string) => `/businesses/${encodeURIComponent(businessId)}/brain`;

/** Contract input types of the item routes (create and update bodies per kind). */
export type CreateBrainServiceRequest = InputOf<typeof createBrainServiceRequestSchema>;
export type UpdateBrainServiceRequest = InputOf<typeof updateBrainServiceRequestSchema>;
export type CreateBrainOfferRequest = InputOf<typeof createBrainOfferRequestSchema>;
export type UpdateBrainOfferRequest = InputOf<typeof updateBrainOfferRequestSchema>;
export type CreateBrainAudienceRequest = InputOf<typeof createBrainAudienceRequestSchema>;
export type UpdateBrainAudienceRequest = InputOf<typeof updateBrainAudienceRequestSchema>;

export type BrainItemListQuery = {
  cursor?: string | undefined;
  limit?: number | undefined;
  status?: 'accepted' | 'draft' | undefined;
};

/** Route segment of each item kind. */
export const BRAIN_ITEM_PATHS = {
  service: 'services',
  offer: 'offers',
  audience: 'audiences',
} as const;

export function createBrainEndpoints(getToken: GetToken) {
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

  /** The value types of one item kind's routes. */
  type ItemTypes = { list: unknown; item: unknown; create: unknown; update: unknown };
  type Parser<T> = { safeParse(input: unknown): { success: true; data: T } | { success: false } };

  /** The item routes of one kind, typed by `T`. */
  function itemRoutes<T extends ItemTypes>(
    segment: (typeof BRAIN_ITEM_PATHS)[keyof typeof BRAIN_ITEM_PATHS],
    listSchema: Parser<T['list']>,
    itemSchema: Parser<T['item']>,
  ) {
    const base = (businessId: string) => `${brainPath(businessId)}/${segment}`;
    const one = (businessId: string, itemId: string) =>
      `${base(businessId)}/${encodeURIComponent(itemId)}`;
    return {
      list: (businessId: string, query: BrainItemListQuery = {}, signal?: AbortSignal) =>
        apiRequest(getToken, {
          method: 'GET',
          path: base(businessId),
          query,
          schema: listSchema,
          ...withSignal(signal),
        }),
      create: (businessId: string, body: T['create'], idempotencyKey: string) =>
        apiRequest(getToken, {
          method: 'POST',
          path: base(businessId),
          body,
          schema: itemSchema,
          idempotencyKey,
        }),
      update: (businessId: string, itemId: string, body: T['update']) =>
        apiRequest(getToken, {
          method: 'PATCH',
          path: one(businessId, itemId),
          body,
          schema: itemSchema,
        }),
      remove: (businessId: string, itemId: string) =>
        apiRequest(getToken, {
          method: 'DELETE',
          path: one(businessId, itemId),
          schema: undefined,
        }),
      restore: (businessId: string, itemId: string) =>
        apiRequest(getToken, {
          method: 'POST',
          path: `${one(businessId, itemId)}/restore`,
          schema: itemSchema,
        }),
    };
  }

  const services = itemRoutes<{
    list: OutputOf<typeof brainServiceListSchema>;
    item: OutputOf<typeof brainServiceSchema>;
    create: CreateBrainServiceRequest;
    update: UpdateBrainServiceRequest;
  }>('services', brainServiceListSchema, brainServiceSchema);
  const offers = itemRoutes<{
    list: OutputOf<typeof brainOfferListSchema>;
    item: OutputOf<typeof brainOfferSchema>;
    create: CreateBrainOfferRequest;
    update: UpdateBrainOfferRequest;
  }>('offers', brainOfferListSchema, brainOfferSchema);
  const audiences = itemRoutes<{
    list: OutputOf<typeof brainAudienceListSchema>;
    item: OutputOf<typeof brainAudienceSchema>;
    create: CreateBrainAudienceRequest;
    update: UpdateBrainAudienceRequest;
  }>('audiences', brainAudienceListSchema, brainAudienceSchema);

  return {
    /** Every field (accepted value and pending draft apart), schemaVersion. Any member. */
    getBrain: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: brainPath(businessId),
        schema: brainSchema,
        ...withSignal(signal),
      }),

    /** Hand edits: only the changed fields, null clears. Saved as accepted (drafts.write). */
    updateBrain: (businessId: string, body: UpdateBrainRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: brainPath(businessId),
        body,
        schema: brainSchema,
      }),

    getBrainCompleteness: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${brainPath(businessId)}/completeness`,
        schema: brainCompletenessSchema,
        ...withSignal(signal),
      }),

    /** Accept drafts by ID, or all with `{ all: true }` (drafts.write). */
    acceptBrainDrafts: (
      businessId: string,
      body: BrainDraftDecisionRequest,
      idempotencyKey: string,
    ) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${brainPath(businessId)}/drafts/accept`,
        body,
        schema: brainDraftDecisionResultSchema,
        idempotencyKey,
      }),

    rejectBrainDrafts: (
      businessId: string,
      body: BrainDraftDecisionRequest,
      idempotencyKey: string,
    ) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${brainPath(businessId)}/drafts/reject`,
        body,
        schema: brainDraftDecisionResultSchema,
        idempotencyKey,
      }),

    /**
     * Write with AI on one field → 202 { jobId }. Poll GET …/jobs/{jobId}: `draft` carries the new
     * draft once completed (null: nothing to write). 409 `ai_write_in_progress` carries the running
     * job's ID.
     */
    writeBrainField: (
      businessId: string,
      fieldKey: BrainFieldKey,
      body: BrainWriteRequest,
      idempotencyKey: string,
    ) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${brainPath(businessId)}/fields/${encodeURIComponent(fieldKey)}/write`,
        body,
        schema: brainWriteResponseSchema,
        idempotencyKey,
      }),

    listBrainServices: services.list,
    createBrainService: services.create,
    updateBrainService: services.update,
    deleteBrainService: services.remove,
    restoreBrainService: services.restore,
    listBrainOffers: offers.list,
    createBrainOffer: offers.create,
    updateBrainOffer: offers.update,
    deleteBrainOffer: offers.remove,
    restoreBrainOffer: offers.restore,
    listBrainAudiences: audiences.list,
    createBrainAudience: audiences.create,
    updateBrainAudience: audiences.update,
    deleteBrainAudience: audiences.remove,
    restoreBrainAudience: audiences.restore,

    // ---- Brochures (shared/brain-sources.ts) -----------------------------------------------------

    /** Checks type and size and returns the signed upload link (drafts.write). */
    createBrochure: (businessId: string, body: UploadRequest, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${brainPath(businessId)}/brochures`,
        body,
        schema: createBrochureResponseSchema,
        idempotencyKey,
      }),

    /** After the PUT: the server checks the file and queues extraction → `extracting`. */
    completeBrochure: (businessId: string, brochureId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${brainPath(businessId)}/brochures/${encodeURIComponent(brochureId)}/complete`,
        schema: brochureSchema,
        idempotencyKey,
      }),

    getBrochure: (businessId: string, brochureId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${brainPath(businessId)}/brochures/${encodeURIComponent(brochureId)}`,
        schema: brochureSchema,
        ...withSignal(signal),
      }),

    getBrochureFoundItems: (businessId: string, brochureId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${brainPath(businessId)}/brochures/${encodeURIComponent(brochureId)}/found-items`,
        schema: foundItemsSchema,
        ...withSignal(signal),
      }),

    confirmBrochureItems: (
      businessId: string,
      brochureId: string,
      body: ConfirmFoundItemsRequest,
      idempotencyKey: string,
    ) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${brainPath(businessId)}/brochures/${encodeURIComponent(brochureId)}/confirm`,
        body,
        schema: confirmFoundItemsResultSchema,
        idempotencyKey,
      }),

    /** Cancels an upload or removes a brochure (the file is deleted). */
    deleteBrochure: (businessId: string, brochureId: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: `${brainPath(businessId)}/brochures/${encodeURIComponent(brochureId)}`,
        schema: undefined,
      }),
  };
}
