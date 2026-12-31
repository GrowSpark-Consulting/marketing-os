/**
 * The main dashboard (contracts shared/main-dashboard.ts; D46). Reading it asks neither Facebook nor AI; only `explain` uses
 * credits.
 */
import {
  dashboardActionsSchema,
  dashboardExplanationSchema,
  mainDashboardSchema,
  type Attribution,
  type explainDashboardRequestSchema,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken, type InputOf } from './client';

export type ExplainNumberBody = InputOf<typeof explainDashboardRequestSchema>;
/** Days (`2027-01-14`) in the business's timezone, both included. */
export type Days = { from: string; to: string };

export function createDashboardEndpoints(getToken: GetToken) {
  const dashboard = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/dashboard`;
  return {
    /** Without days: the last 30, today included. */
    getDashboard: (
      businessId: string,
      days: Days | null,
      attribution: Attribution,
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: dashboard(businessId),
        query: { from: days?.from, to: days?.to, attribution },
        schema: mainDashboardSchema,
        ...(signal ? { signal } : {}),
      }),

    getActions: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${dashboard(businessId)}/actions`,
        schema: dashboardActionsSchema,
        ...(signal ? { signal } : {}),
      }),

    /** What is behind one number. Uses credits: only on a click. Up to about 20 seconds. */
    explain: (businessId: string, body: ExplainNumberBody, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${dashboard(businessId)}/explain`,
        body,
        idempotencyKey: key,
        schema: dashboardExplanationSchema,
      }),
  };
}
