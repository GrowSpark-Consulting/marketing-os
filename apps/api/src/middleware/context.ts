/**
 * Runs the rest of the request inside a request context (packages/core/src/context.ts) with the
 * request ID and actor type `user`. Authentication (day 3) adds the user; requireBusiness (day 3)
 * adds the business and role, which makes `getContext().db` the tenant-scoped client.
 */
import { runWithContext, type TenantDatabase } from '@marketing-os/core';
import type { RequestHandler } from 'express';
import { requestIdOf } from './request-logger.js';

export function requestContext(database: TenantDatabase): RequestHandler {
  return (req, _res, next) => {
    runWithContext({ requestId: requestIdOf(req), actorType: 'user', database }, next);
  };
}
