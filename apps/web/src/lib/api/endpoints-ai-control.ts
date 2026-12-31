/**
 * How far the AI may go: the Owner's pause (contracts shared/ai.ts; D41), and the autonomy level with its limits (contracts
 * shared/approval-policy.ts; D39). Every member reads; only an Owner pauses, Owner and Admin change the level and the limits.
 */
import { aiPauseSchema, autonomySchema, type UpdateAutonomyRequest } from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

export function createAiControlEndpoints(getToken: GetToken) {
  const base = (businessId: string) => `/businesses/${encodeURIComponent(businessId)}`;
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});
  return {
    getAiPause: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${base(businessId)}/ai/pause`,
        schema: aiPauseSchema,
        ...withSignal(signal),
      }),

    /** Repeating it changes nothing. */
    setAiPause: (businessId: string, paused: boolean) =>
      apiRequest(getToken, {
        method: 'PUT',
        path: `${base(businessId)}/ai/pause`,
        body: { paused },
        schema: aiPauseSchema,
      }),

    getAutonomy: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${base(businessId)}/autonomy`,
        schema: autonomySchema,
        ...withSignal(signal),
      }),

    /** Only what changes; `null` turns a limit off. */
    updateAutonomy: (businessId: string, body: UpdateAutonomyRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: `${base(businessId)}/autonomy`,
        body,
        schema: autonomySchema,
      }),
  };
}
