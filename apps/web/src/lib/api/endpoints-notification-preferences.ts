/** Which emails the signed-in member gets (contracts shared/notifications.ts; D41). Every member, only their own. */
import {
  notificationPreferencesSchema,
  type UpdateNotificationPreferencesRequest,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

export function createNotificationPreferencesEndpoints(getToken: GetToken) {
  const preferences = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/notifications/preferences`;
  return {
    getPreferences: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: preferences(businessId),
        schema: notificationPreferencesSchema,
        ...(signal ? { signal } : {}),
      }),

    /** Only what changes. */
    updatePreferences: (businessId: string, body: UpdateNotificationPreferencesRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: preferences(businessId),
        body,
        schema: notificationPreferencesSchema,
      }),
  };
}
