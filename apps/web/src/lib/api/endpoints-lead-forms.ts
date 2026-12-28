/**
 * Lead forms and the leads inbox (contracts shared/lead-forms.ts; D23 "Day 16 results").
 */
import {
  leadFormListSchema,
  leadFormSchema,
  leadListSchema,
  leadSchema,
  type createLeadFormRequestSchema,
  type listLeadFormsQuerySchema,
  type listLeadsQuerySchema,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken, type InputOf } from './client';

export type CreateLeadFormBody = InputOf<typeof createLeadFormRequestSchema>;
type Query<T> = { [K in keyof T]?: string | number | undefined };
export type LeadFormsQuery = Query<InputOf<typeof listLeadFormsQuerySchema>>;
export type LeadsQuery = Query<InputOf<typeof listLeadsQuerySchema>>;

export function createLeadFormsEndpoints(getToken: GetToken) {
  const base = (businessId: string) => `/businesses/${encodeURIComponent(businessId)}`;
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

  return {
    listLeadForms: (businessId: string, query: LeadFormsQuery = {}, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${base(businessId)}/lead-forms`,
        query,
        schema: leadFormListSchema,
        ...withSignal(signal),
      }),

    /** Creates the form on the Facebook Page. Reuse the key when the same form is sent again. */
    createLeadForm: (businessId: string, body: CreateLeadFormBody, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${base(businessId)}/lead-forms`,
        body,
        idempotencyKey,
        schema: leadFormSchema,
      }),

    /** Reads the forms made in Meta's own tools into our list. */
    refreshLeadForms: (businessId: string, pageId: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${base(businessId)}/lead-forms/refresh`,
        body: { pageId },
        schema: leadFormListSchema,
      }),

    listLeads: (businessId: string, query: LeadsQuery = {}, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${base(businessId)}/leads`,
        query,
        schema: leadListSchema,
        ...withSignal(signal),
      }),

    getLead: (businessId: string, leadId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${base(businessId)}/leads/${encodeURIComponent(leadId)}`,
        schema: leadSchema,
        ...withSignal(signal),
      }),
  };
}

export type LeadFormsEndpoints = ReturnType<typeof createLeadFormsEndpoints>;
