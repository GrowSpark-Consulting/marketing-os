/**
 * Lead forms, the Page lead subscription and the leads inbox (Week 3 plan day 16; V1 plan 3.1 steps
 * 4 and 6). Contract: packages/contracts/src/shared/lead-forms.ts. The work is in the gateway's
 * LeadForms and MetaLeads services; these handlers validate input and shape output (rule 10).
 *
 *   GET    …/lead-forms                                  any member
 *   POST   …/lead-forms                                  Owner, Admin, Editor (drafts.write) → 201
 *   GET    …/lead-forms/{formId}                         any member
 *   POST   …/lead-forms/refresh                          Owner, Admin, Editor (drafts.write)
 *   POST   …/connections/meta/pages/{assetId}/lead-webhook    Owner, Admin (business.settings)
 *   DELETE …/connections/meta/pages/{assetId}/lead-webhook    Owner, Admin (business.settings)
 *   GET    …/leads                                       any member
 *   GET    …/leads/{leadId}                              any member
 */
import {
  connectedAssetSchema,
  createLeadFormRequestSchema,
  leadFormListSchema,
  leadFormSchema,
  leadListSchema,
  leadSchema,
  listLeadFormsQuerySchema,
  listLeadsQuerySchema,
  refreshLeadFormsRequestSchema,
} from '@marketing-os/contracts';
import { ServiceUnavailableError } from '@marketing-os/core';
import type { LeadForms, MetaLeads } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

type FormParams = { formId: string };
type LeadParams = { leadId: string };
type AssetParams = { assetId: string };

const EMPTY = z.strictObject({});

function notConfigured(): ServiceUnavailableError {
  return new ServiceUnavailableError('Facebook leads are not set up on this server yet.', {
    details: { reason: 'meta_not_configured' },
  });
}

function forms(deps: RouteDependencies): LeadForms {
  if (deps.metaLeadForms === undefined) throw notConfigured();
  return deps.metaLeadForms;
}

function leads(deps: RouteDependencies): MetaLeads {
  if (deps.metaLeads === undefined) throw notConfigured();
  return deps.metaLeads;
}

export interface LeadFormHandlers {
  listForms: RequestHandler;
  createForm: RequestHandler;
  getForm: RequestHandler<FormParams>;
  refreshForms: RequestHandler;
  subscribePage: RequestHandler<AssetParams>;
  unsubscribePage: RequestHandler<AssetParams>;
  listLeads: RequestHandler;
  getLead: RequestHandler<LeadParams>;
}

export function leadFormHandlers(deps: RouteDependencies): LeadFormHandlers {
  return {
    listForms: async (req, res) => {
      const query = parseInput(listLeadFormsQuerySchema, req.query);
      sendJson(res, leadFormListSchema, await forms(deps).list(query));
    },
    createForm: async (req, res) => {
      const input = parseInput(createLeadFormRequestSchema, req.body);
      sendJson(res, leadFormSchema, await forms(deps).create(input), 201);
    },
    getForm: async (req, res) => {
      sendJson(res, leadFormSchema, await forms(deps).get(req.params.formId));
    },
    refreshForms: async (req, res) => {
      const input = parseInput(refreshLeadFormsRequestSchema, req.body);
      sendJson(res, leadFormListSchema, await forms(deps).refresh(input.pageId));
    },
    subscribePage: async (req, res) => {
      parseInput(EMPTY, req.body ?? {});
      sendJson(res, connectedAssetSchema, await forms(deps).subscribePage(req.params.assetId));
    },
    unsubscribePage: async (req, res) => {
      sendJson(res, connectedAssetSchema, await forms(deps).unsubscribePage(req.params.assetId));
    },
    listLeads: async (req, res) => {
      const query = parseInput(listLeadsQuerySchema, req.query);
      sendJson(res, leadListSchema, await leads(deps).list(query));
    },
    getLead: async (req, res) => {
      sendJson(res, leadSchema, await leads(deps).get(req.params.leadId));
    },
  };
}
