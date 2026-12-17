/**
 * One function per route in packages/contracts/src/shared/accounts.ts and shared/ai.ts. Request
 * bodies use the contract's input types and every response is checked against the contract's schema.
 */
import {
  acceptInvitationResponseSchema,
  aiEstimateSchema,
  aiReminderListSchema,
  aiTestResponseSchema,
  aiUsageSchema,
  jobStatusSchema,
  type AiEstimateRequest,
  businessSchema,
  invitationListSchema,
  invitationSchema,
  memberListSchema,
  memberSchema,
  meResponseSchema,
  type AcceptInvitationRequest,
  type CreateBusinessRequest,
  type CreateInvitationRequest,
  type InvitationStatus,
  type UpdateBusinessRequest,
  type UpdateMemberRequest,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

const businessPath = (businessId: string) => `/businesses/${encodeURIComponent(businessId)}`;

export type ListQuery = { cursor?: string | undefined; limit?: number | undefined };

export function createEndpoints(getToken: GetToken) {
  return {
    getMe: (signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: '/me',
        schema: meResponseSchema,
        ...(signal ? { signal } : {}),
      }),

    createBusiness: (body: CreateBusinessRequest, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: '/businesses',
        body,
        schema: businessSchema,
        idempotencyKey,
      }),

    getBusiness: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: businessPath(businessId),
        schema: businessSchema,
        ...(signal ? { signal } : {}),
      }),

    updateBusiness: (businessId: string, body: UpdateBusinessRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: businessPath(businessId),
        body,
        schema: businessSchema,
      }),

    listMembers: (businessId: string, query: ListQuery = {}, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${businessPath(businessId)}/members`,
        query,
        schema: memberListSchema,
        ...(signal ? { signal } : {}),
      }),

    updateMember: (businessId: string, memberId: string, body: UpdateMemberRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: `${businessPath(businessId)}/members/${encodeURIComponent(memberId)}`,
        body,
        schema: memberSchema,
      }),

    removeMember: (businessId: string, memberId: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: `${businessPath(businessId)}/members/${encodeURIComponent(memberId)}`,
        schema: undefined,
      }),

    createInvitation: (businessId: string, body: CreateInvitationRequest, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${businessPath(businessId)}/invitations`,
        body,
        schema: invitationSchema,
        idempotencyKey,
      }),

    listInvitations: (
      businessId: string,
      query: ListQuery & { status?: InvitationStatus | undefined } = {},
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${businessPath(businessId)}/invitations`,
        query,
        schema: invitationListSchema,
        ...(signal ? { signal } : {}),
      }),

    revokeInvitation: (businessId: string, invitationId: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: `${businessPath(businessId)}/invitations/${encodeURIComponent(invitationId)}`,
        schema: undefined,
      }),

    acceptInvitation: (body: AcceptInvitationRequest, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: '/invitations/accept',
        body,
        schema: acceptInvitationResponseSchema,
        idempotencyKey,
      }),

    // ---- AI (contracts shared/ai.ts; Week 1 plan days 4–5) ----------------------------------------

    /** Credits used this month, the allowance level and whether AI is paused. Any member. */
    getAiUsage: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${businessPath(businessId)}/ai/usage`,
        schema: aiUsageSchema,
        ...(signal ? { signal } : {}),
      }),

    /** The heavy-task notice's estimate. No side effects, so it is safe to repeat. Any member. */
    estimateAi: (businessId: string, body: AiEstimateRequest, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${businessPath(businessId)}/ai/estimate`,
        body,
        schema: aiEstimateSchema,
        ...(signal ? { signal } : {}),
      }),

    /** The signed-in member's tasks with the heavy-task notice turned off. Any member. */
    listAiReminders: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${businessPath(businessId)}/ai/reminders`,
        schema: aiReminderListSchema,
        ...(signal ? { signal } : {}),
      }),

    /** "Don't remind me for this task" (Owner, Admin, Editor). Saved per member, per business. */
    muteAiReminder: (businessId: string, task: string) =>
      apiRequest(getToken, {
        method: 'PUT',
        path: `${businessPath(businessId)}/ai/reminders/${encodeURIComponent(task)}`,
        schema: undefined,
      }),

    /** Shows the heavy-task notice for this task again (Owner, Admin, Editor). */
    unmuteAiReminder: (businessId: string, task: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: `${businessPath(businessId)}/ai/reminders/${encodeURIComponent(task)}`,
        schema: undefined,
      }),

    /**
     * Queues one short AI test generation (Owner, Admin) → 202 { jobId }. The API takes no
     * Idempotency-Key here yet (Dev A: Day 6), so callers must not send it twice.
     */
    startAiTest: (businessId: string, body: { confirmed?: boolean } = {}) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${businessPath(businessId)}/ai/test`,
        body,
        schema: aiTestResponseSchema,
      }),

    /** A background job of this business. 404 for another business's job or after 24 hours. */
    getJob: (businessId: string, jobId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${businessPath(businessId)}/jobs/${encodeURIComponent(jobId)}`,
        schema: jobStatusSchema,
        ...(signal ? { signal } : {}),
      }),
  };
}

export type Endpoints = ReturnType<typeof createEndpoints>;
