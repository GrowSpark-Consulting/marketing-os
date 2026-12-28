/**
 * Meta's server-to-server callbacks and the public deletion status (Week 2 plan day 13; D23).
 * No sign-in: Meta's servers call the two POSTs, anyone with a code reads the status.
 *
 *   POST /api/v1/connections/meta/deauthorize                 form field signed_request → 200 {}
 *   POST /api/v1/connections/meta/data-deletion               form field signed_request → 200 { url, confirmation_code }
 *   GET  /api/v1/connections/meta/data-deletion/{code}        → metaDataDeletionStatusSchema
 *
 * - The signed_request is verified (HMAC-SHA256 with our app secret, constant-time) before anything
 *   is read; a bad one is 400 with no detail. Meta's user ID is never logged or stored in clear.
 * - The same request twice (same kind, user and issued_at) returns the same confirmation code and
 *   queues nothing new.
 * - The request, its jobs and the hub's deliveries are stored together or not at all. If that fails, the answer
 *   is a 5xx and Meta tries again (day 23).
 * - Each affected business gets one job (`meta.data_deletion`, in that business's context): the
 *   token is deleted from the vault and the defaults cleared; a deauthorise leaves the connection
 *   `needs_reconnect` (access_removed), a data deletion also removes the assets and marks it
 *   `disconnected` (by the system). Logged; Owners get the vault's email alert.
 * - On a forwarder hub (day 22, D23) every other deployment hears of the request too, with Meta's user ID as a
 *   hash, and the status is "completed" only when all of them are done.
 * - The status page shows only status and dates, plus the support address (platform setting).
 */
import { randomBytes } from 'node:crypto';
import { DATA_DELETION_CODE_PATTERN, metaDataDeletionStatusSchema } from '@marketing-os/contracts';
import { parseSignedRequest } from '@marketing-os/connector-meta';
import {
  getContext,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
  type Logger,
} from '@marketing-os/core';
import type { HashedRequest, RecordedDeletion } from '@marketing-os/db/meta-callbacks';
import { metaDataDeletionJob } from '@marketing-os/gateway';
import { outboxRow } from '@marketing-os/queue';
import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

/** The web app's public status page Meta links to. */
export const DATA_DELETION_STATUS_PATH = '/meta/data-deletion';

const deletionResponseSchema = z.strictObject({ url: z.url(), confirmation_code: z.string() });
const emptySchema = z.strictObject({});

function callbacks(deps: RouteDependencies) {
  if (deps.metaCallbacks === undefined) {
    throw new ServiceUnavailableError('Connecting Facebook is not set up on this server yet.', {
      details: { reason: 'meta_not_configured' },
    });
  }
  return deps.metaCallbacks;
}

function verified(req: Request, appSecret: string) {
  const body: unknown = req.body;
  const raw =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)['signed_request']
      : undefined;
  const parsed = parseSignedRequest(raw, appSecret);
  if (parsed === null) throw new ValidationError('The signed request is invalid.');
  return parsed;
}

async function handleRequest(
  deps: RouteDependencies,
  req: Request,
  kind: 'deauthorize' | 'data_deletion',
): Promise<string> {
  const signed = verified(req, callbacks(deps).appSecret);
  const who = { externalUserId: signed.userId, issuedAt: signed.issuedAt };
  return (await takeRemoval(deps, kind, who, req.log)).confirmationCode;
}

/** A request whose sender is checked: Meta, or the hub of a shared Meta app (forwarder.ts). */
export async function takeRemoval(
  deps: RouteDependencies,
  kind: 'deauthorize' | 'data_deletion',
  who: HashedRequest | { externalUserId: string; issuedAt: number },
  log: Logger,
): Promise<RecordedDeletion> {
  const { forwarder } = deps;
  const requestId = getContext().requestId;
  // One transaction for the request, its jobs and what a hub passes on (day 23). A failure is thrown and becomes
  // a 5xx, so Meta (or the hub) asks again: never a 200 for something that is not stored.
  const recorded = await callbacks(deps).store.recordRequest({
    kind,
    ...who,
    ...(forwarder?.mode === 'hub' ? { spokes: [...forwarder.keys.keys()] } : {}),
    newConfirmationCode: randomBytes(16).toString('base64url'),
    jobFor: (deletionId, { businessId, connectionId }) =>
      outboxRow(metaDataDeletionJob, {
        businessId,
        correlationId: requestId,
        deletionId,
        connectionId,
        kind,
      }),
  });
  log.info(
    { kind, created: recorded.created, businesses: recorded.businesses },
    'meta callback recorded',
  );
  return recorded;
}

/** Router for /api/v1/connections/meta (public). */
export function metaCallbacksRouter(deps: RouteDependencies): Router {
  const router = Router();
  // Meta posts an HTML form (application/x-www-form-urlencoded); a signed_request is small.
  const form = express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 10 });

  router.post('/deauthorize', form, async (req, res) => {
    await handleRequest(deps, req, 'deauthorize');
    sendJson(res, emptySchema, {});
  });

  router.post('/data-deletion', form, async (req, res) => {
    const code = await handleRequest(deps, req, 'data_deletion');
    const url = `${callbacks(deps).webAppUrl}${DATA_DELETION_STATUS_PATH}?code=${code}`;
    sendJson(res, deletionResponseSchema, { url, confirmation_code: code });
  });

  router.get('/data-deletion/:code', async (req, res) => {
    const meta = callbacks(deps);
    const code = req.params.code;
    if (!DATA_DELETION_CODE_PATTERN.test(code)) throw new NotFoundError();
    const found = await meta.store.findByCode(code);
    if (found === null) throw new NotFoundError();
    sendJson(res, metaDataDeletionStatusSchema, {
      status: found.status,
      receivedAt: found.receivedAt.toISOString(),
      completedAt: found.completedAt?.toISOString() ?? null,
      supportEmail: await meta.supportEmail(),
    });
  });

  return router;
}
