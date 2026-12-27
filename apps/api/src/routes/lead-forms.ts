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
import {
  createLeadForms,
  createMetaLeads,
  type LeadForms,
  type MetaLeads,
} from '@marketing-os/gateway';
import { isUuid, NotFoundError } from '@marketing-os/core';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

type FormParams = { formId: string };
type LeadParams = { leadId: string };
type AssetParams = { assetId: string };

const EMPTY = z.strictObject({});

/** An ID from the URL; anything that is not an ID is simply not found (day 17: it was a 500). */
function idOf(value: string): string {
  if (!isUuid(value)) throw new NotFoundError();
  return value;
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
  // Without the services (a server with no Meta app): reads still work from our tables; anything
  // that needs Meta answers 503 meta_not_configured (after the 404 for an unknown row).
  const formService: LeadForms =
    deps.metaLeadForms ?? createLeadForms({ vault: deps.vault ?? null, meta: null });
  const leadService: MetaLeads =
    deps.metaLeads ?? createMetaLeads({ vault: deps.vault ?? null, meta: null });
  return {
    listForms: async (req, res) => {
      const query = parseInput(listLeadFormsQuerySchema, req.query);
      sendJson(res, leadFormListSchema, await formService.list(query));
    },
    createForm: async (req, res) => {
      const input = parseInput(createLeadFormRequestSchema, req.body);
      sendJson(res, leadFormSchema, await formService.create(input), 201);
    },
    getForm: async (req, res) => {
      sendJson(res, leadFormSchema, await formService.get(idOf(req.params.formId)));
    },
    refreshForms: async (req, res) => {
      const input = parseInput(refreshLeadFormsRequestSchema, req.body);
      sendJson(res, leadFormListSchema, await formService.refresh(input.pageId));
    },
    subscribePage: async (req, res) => {
      parseInput(EMPTY, req.body ?? {});
      sendJson(
        res,
        connectedAssetSchema,
        await formService.subscribePage(idOf(req.params.assetId)),
      );
    },
    unsubscribePage: async (req, res) => {
      sendJson(
        res,
        connectedAssetSchema,
        await formService.unsubscribePage(idOf(req.params.assetId)),
      );
    },
    listLeads: async (req, res) => {
      const query = parseInput(listLeadsQuerySchema, req.query);
      sendJson(res, leadListSchema, await leadService.list(query));
    },
    getLead: async (req, res) => {
      sendJson(res, leadSchema, await leadService.get(idOf(req.params.leadId)));
    },
  };
}
