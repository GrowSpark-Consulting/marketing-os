/**
 * Deleting a whole business (contracts shared/business-deletion.ts; D36). Any member reads the state, also while the business is
 * locked; scheduling and cancelling need the Owner and a recent sign-in (wrap them in useReverifiedAction).
 */
import { businessDeletionSchema } from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

export function createBusinessDeletionEndpoints(getToken: GetToken) {
  const deletion = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/deletion`;
  return {
    getDeletion: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: deletion(businessId),
        schema: businessDeletionSchema,
        ...(signal ? { signal } : {}),
      }),

    /** Locks the business at once; everything goes after `graceDays`. */
    scheduleDeletion: (businessId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: deletion(businessId),
        schema: businessDeletionSchema,
        idempotencyKey,
      }),

    cancelDeletion: (businessId: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${deletion(businessId)}/cancel`,
        schema: businessDeletionSchema,
      }),
  };
}
