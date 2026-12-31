/**
 * How new leads are answered (contracts shared/lead-replies.ts; D44, Week 8 contract answers section 4): the instant reply to
 * the same person, the team's reminder of a lead that is still New, and quiet hours. Every member reads; Owner and Admin change.
 */
import {
  leadResponseSettingsSchema,
  type UpdateLeadResponseSettingsRequest,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

export function createLeadResponseEndpoints(getToken: GetToken) {
  const settings = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/lead-response/settings`;
  return {
    getLeadResponseSettings: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: settings(businessId),
        schema: leadResponseSettingsSchema,
        ...(signal ? { signal } : {}),
      }),

    /** Only what changes; at least one setting. */
    updateLeadResponseSettings: (businessId: string, body: UpdateLeadResponseSettingsRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: settings(businessId),
        body,
        schema: leadResponseSettingsSchema,
      }),
  };
}
