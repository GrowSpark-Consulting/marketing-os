/**
 * The Meta Ads dashboard (contracts shared/meta-dashboard.ts; D31). Reading it asks neither Facebook nor AI;
 * only `explain` uses credits.
 */
import {
  metaDashboardSchema,
  metaMetricExplanationSchema,
  type explainMetaMetricRequestSchema,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken, type InputOf } from './client';

export type ExplainMetricBody = InputOf<typeof explainMetaMetricRequestSchema>;
/** Days (`2027-01-14`) in the ad account's timezone, both included. */
export type DashboardDays = { from: string; to: string };

export function createMetaDashboardEndpoints(getToken: GetToken) {
  const dashboard = (businessId: string) =>
    `/businesses/${encodeURIComponent(businessId)}/meta/dashboard`;
  return {
    /** Without days: the last 30, today included. */
    getDashboard: (businessId: string, days: DashboardDays | null, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: dashboard(businessId),
        query: { from: days?.from, to: days?.to },
        schema: metaDashboardSchema,
        ...(signal ? { signal } : {}),
      }),

    /** What is behind one number. Uses credits: only on a click. Up to about 20 seconds. */
    explain: (businessId: string, body: ExplainMetricBody, key: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${dashboard(businessId)}/explain`,
        body,
        idempotencyKey: key,
        schema: metaMetricExplanationSchema,
      }),
  };
}
