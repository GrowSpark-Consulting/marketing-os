/**
 * Deleting a whole business (D36; contracts shared/business-deletion.ts). These are the only routes that answer while
 * the business is locked (`whileLocked` in the route registry); both changes go through the gateway.
 */
import { businessDeletionSchema, type BusinessDeletion } from '@marketing-os/contracts';
import {
  BUSINESS_CANCEL_DELETION_ACTION,
  BUSINESS_DELETE_ACTION,
  deletionGraceDays,
  readBusinessDeletion,
} from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

export function businessDeletionHandlers(
  deps: RouteDependencies,
): Record<'get' | 'schedule' | 'cancel', RequestHandler> {
  async function view(): Promise<BusinessDeletion> {
    const deletion = await readBusinessDeletion();
    return {
      status:
        deletion === null ? 'none' : deletion.eraseStartedAt === null ? 'scheduled' : 'deleting',
      requestedAt: deletion?.deletionRequestedAt.toISOString() ?? null,
      dueAt: deletion?.deletionDueAt.toISOString() ?? null,
      graceDays: await deletionGraceDays(deps.platform),
    };
  }
  const change =
    (type: string, status: number): RequestHandler =>
    async (_req, res) => {
      const result = await deps.gateway.execute({ type, input: {} });
      if (result.outcome !== 'queued') throw new Error(`${type} never waits for approval.`);
      sendJson(res, businessDeletionSchema, await view(), status);
    };
  const get: RequestHandler = async (_req, res) => {
    sendJson(res, businessDeletionSchema, await view());
  };
  return {
    get,
    schedule: change(BUSINESS_DELETE_ACTION, 202),
    cancel: change(BUSINESS_CANCEL_DELETION_ACTION, 200),
  };
}
