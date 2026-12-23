/**
 * Connect with Facebook (Week 2 plan day 13; V1 plan 3.1 steps 1–5, 9.7; D13, D23). Contract:
 * packages/contracts/src/shared/connections.ts. The work is in the gateway's MetaConnections
 * service; these handlers validate the input and shape the output.
 *
 *   GET    …/connections/meta                    any member
 *   POST   …/connections/meta/start              Owner + recent sign-in (CONNECTED_ACCOUNT_CHANGE)
 *   POST   …/connections/meta/complete           Owner + recent sign-in
 *   DELETE …/connections/meta                    Owner + recent sign-in
 *   GET    …/connections/meta/assets             any member
 *   PUT    …/connections/meta/assets/selection   Owner + recent sign-in
 *   POST   …/connections/meta/assets/refresh     Owner, Admin (business.settings) → 202 { jobId }
 *   GET    …/connections/meta/defaults           any member
 *   PUT    …/connections/meta/defaults           Owner, Admin (business.settings)
 *
 * No response ever holds a token, Meta user ID or granted-scopes string: each one is parsed with the
 * contract's strict schema before it is sent.
 */
import {
  completeMetaConnectionRequestSchema,
  connectedAssetsSchema,
  metaConnectionSchema,
  metaDefaultsSchema,
  refreshConnectedAssetsResponseSchema,
  startMetaConnectionRequestSchema,
  startMetaConnectionResponseSchema,
  updateAssetSelectionRequestSchema,
  updateMetaDefaultsRequestSchema,
} from '@marketing-os/contracts';
import { ServiceUnavailableError } from '@marketing-os/core';
import type { MetaConnections } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

function service(deps: RouteDependencies): MetaConnections {
  if (deps.metaConnections === undefined) {
    throw new ServiceUnavailableError('Connecting Facebook is not set up on this server yet.', {
      details: { reason: 'meta_not_configured' },
    });
  }
  return deps.metaConnections;
}

export function getMetaConnectionHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, metaConnectionSchema, await service(deps).get());
  };
}

export function startMetaConnectionHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    parseInput(startMetaConnectionRequestSchema, req.body ?? {});
    sendJson(res, startMetaConnectionResponseSchema, await service(deps).start());
  };
}

export function completeMetaConnectionHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(completeMetaConnectionRequestSchema, req.body);
    sendJson(res, metaConnectionSchema, await service(deps).complete(input));
  };
}

export function disconnectMetaHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, metaConnectionSchema, await service(deps).disconnect());
  };
}

export function listMetaAssetsHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, connectedAssetsSchema, await service(deps).assets());
  };
}

export function updateMetaAssetSelectionHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(updateAssetSelectionRequestSchema, req.body);
    sendJson(res, connectedAssetsSchema, await service(deps).updateSelection(input));
  };
}

export function refreshMetaAssetsHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, refreshConnectedAssetsResponseSchema, await service(deps).refresh(), 202);
  };
}

export function getMetaDefaultsHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    sendJson(res, metaDefaultsSchema, await service(deps).defaults());
  };
}

export function updateMetaDefaultsHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(updateMetaDefaultsRequestSchema, req.body);
    sendJson(res, metaDefaultsSchema, await service(deps).updateDefaults(input));
  };
}
