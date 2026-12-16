/**
 * One function per route in packages/contracts/src/shared/accounts.ts. Request bodies use the
 * contract's input types and every response is checked against the contract's schema.
 */
import {
  acceptInvitationResponseSchema,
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
  };
}

export type Endpoints = ReturnType<typeof createEndpoints>;
