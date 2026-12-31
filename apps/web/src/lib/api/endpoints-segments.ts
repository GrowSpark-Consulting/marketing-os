/**
 * Segments: saved filters on contacts (contracts shared/segments.ts; D35, D47). Every member reads and previews; Owner, Admin and
 * Editor create, change, delete and ask AI for a suggestion (`drafts.write`).
 */
import {
  segmentCountSchema,
  segmentListSchema,
  segmentPreviewSchema,
  segmentSchema,
  segmentSuggestionSchema,
  type CreateSegmentRequest,
  type PreviewSegmentRequest,
  type UpdateSegmentRequest,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

export function createSegmentsEndpoints(getToken: GetToken) {
  const segments = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/contacts/segments`;
  const segment = (businessId: string, segmentId: string) =>
    `${segments(businessId)}/${encodeURIComponent(segmentId)}`;
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});
  return {
    /** By name. */
    listSegments: (
      businessId: string,
      query: { cursor?: string | undefined; limit?: number | undefined } = {},
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: segments(businessId),
        query,
        schema: segmentListSchema,
        ...withSignal(signal),
      }),

    getSegment: (businessId: string, segmentId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: segment(businessId, segmentId),
        schema: segmentSchema,
        ...withSignal(signal),
      }),

    createSegment: (businessId: string, body: CreateSegmentRequest, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: segments(businessId),
        body,
        schema: segmentSchema,
        idempotencyKey,
      }),

    /** `rules` replaces all rules. */
    updateSegment: (businessId: string, segmentId: string, body: UpdateSegmentRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: segment(businessId, segmentId),
        body,
        schema: segmentSchema,
      }),

    deleteSegment: (businessId: string, segmentId: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: segment(businessId, segmentId),
        schema: undefined,
      }),

    countSegment: (businessId: string, segmentId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${segment(businessId, segmentId)}/count`,
        schema: segmentCountSchema,
        ...withSignal(signal),
      }),

    /** Rules that are not saved: how many people, and the first of them. */
    previewSegment: (businessId: string, body: PreviewSegmentRequest, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${segments(businessId)}/preview`,
        body,
        schema: segmentPreviewSchema,
        ...withSignal(signal),
      }),

    /** AI turns a sentence into rules. Saves nothing; uses AI credits. */
    suggestSegment: (businessId: string, sentence: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${segments(businessId)}/suggest`,
        body: { sentence },
        schema: segmentSuggestionSchema,
        idempotencyKey,
      }),
  };
}
