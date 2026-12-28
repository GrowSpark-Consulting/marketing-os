/**
 * The forwarder of the shared Meta app (day 22; D23 "Forwarder"), between our own deployments only. Public in
 * the sense that no person signs in: every call carries the signature of one spoke's secret.
 *
 *   on the hub     POST /api/v1/forwarder/pages/claim      { pageId }   → {}, or 409 page_already_linked_elsewhere
 *                  POST /api/v1/forwarder/pages/release    { pageIds }  → {}
 *                  POST /api/v1/forwarder/pages/sync       { pageIds }  → { conflicts }
 *   on a spoke     POST /api/v1/forwarder/events           a lead or a removal → { status }
 *
 * The signature is checked first, over the raw body (app.ts keeps it as bytes for this path): a wrong or old one
 * and one that was used before are the same 401. With the forwarder off, or on the other kind of deployment, the
 * route is 404. A forwarded event then goes the same way as one from Meta itself.
 */
import {
  checkForwarderCall,
  FORWARDER_HEADERS,
  NotFoundError,
  SIGNATURE_WINDOW_MS,
  UnauthenticatedError,
  ValidationError,
  type ForwarderCheck,
} from '@marketing-os/core';
import {
  claimPageSchema,
  forwardedEventSchema,
  forwardedResultSchema,
  FORWARDER_PATH,
  FORWARDER_ROUTES,
  pageLinkedElsewhere,
  pageListSchema,
  syncResultSchema,
} from '@marketing-os/gateway';
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { sendJson } from '../http.js';
import type { ForwarderDependencies, RouteDependencies } from './deps.js';
import { takeRemoval } from './meta-callbacks.js';
import { takeLeads } from './meta-webhook.js';

export const FORWARDER_BODY_LIMIT = '256kb';
const emptySchema = z.strictObject({});

type Checked = { spoke: string; check: Extract<ForwarderCheck, { ok: true }> };
const checked = new WeakMap<Request, Checked | string>();

/** Whose call it is, worked out once; a text says why it is nobody's. The nonce is not taken here. */
function callerOf(req: Request, forwarder: ForwarderDependencies): Checked | string {
  const known = checked.get(req);
  if (known !== undefined) return known;
  const work = (): Checked | string => {
    const body: unknown = req.body;
    const spoke = req.get(FORWARDER_HEADERS.spoke) ?? '';
    const key = forwarder.keys.get(spoke);
    if (req.method !== 'POST' || !Buffer.isBuffer(body) || key === undefined) return 'unknown';
    const route = req.originalUrl.slice(FORWARDER_PATH.length);
    const check = checkForwarderCall(key, { spoke, route, body }, (h) => req.get(h), new Date());
    return check.ok ? { spoke, check } : check.reason;
  };
  const result = work();
  checked.set(req, result);
  return result;
}

/** In front of the general per-IP limit: a busy hub is one address, and its signed calls never count. */
export function forwarderIpLimit(
  forwarder: ForwarderDependencies | undefined,
  limit: RequestHandler,
): RequestHandler {
  return (req, res, next) => {
    const ours =
      forwarder !== undefined &&
      req.originalUrl.startsWith(`${FORWARDER_PATH}/`) &&
      typeof callerOf(req, forwarder) !== 'string';
    if (ours) next();
    else return limit(req, res, next);
  };
}

export function forwarderRouter(deps: RouteDependencies): Router {
  const router = Router();

  /** The signed body, for a deployment of this mode only. */
  async function read<T>(
    req: Request,
    mode: ForwarderDependencies['mode'],
    schema: z.ZodType<T>,
  ): Promise<{ forwarder: ForwarderDependencies; spoke: string; input: T }> {
    const { forwarder } = deps;
    if (forwarder?.mode !== mode) throw new NotFoundError();
    const caller = callerOf(req, forwarder);
    const refuse = (reason: string) => {
      req.log.warn({ reason }, 'forwarder call refused');
      return new UnauthenticatedError('The signature is invalid.');
    };
    if (typeof caller === 'string') throw refuse(caller);
    const { nonce, expiresAt } = caller.check;
    if (!(await forwarder.store.useNonce(nonce, expiresAt, new Date()))) throw refuse('replay');
    let json: unknown;
    try {
      json = JSON.parse((req.body as Buffer).toString('utf8'));
    } catch {
      throw new ValidationError('The body is not JSON.');
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ValidationError('The body is invalid.');
    return { forwarder, spoke: caller.spoke, input: parsed.data };
  }

  router.post(FORWARDER_ROUTES.claim, async (req, res) => {
    const { forwarder, spoke, input } = await read(req, 'hub', claimPageSchema);
    const result = await forwarder.store.claimPage(input.pageId, spoke, new Date());
    req.log.info({ spoke, pageId: input.pageId, result }, 'forwarder page claim');
    if (result === 'taken') throw pageLinkedElsewhere();
    sendJson(res, emptySchema, {});
  });
  router.post(FORWARDER_ROUTES.release, async (req, res) => {
    const { forwarder, spoke, input } = await read(req, 'hub', pageListSchema);
    await forwarder.store.releasePages(input.pageIds, spoke);
    req.log.info({ spoke, pageIds: input.pageIds }, 'forwarder pages released');
    sendJson(res, emptySchema, {});
  });
  router.post(FORWARDER_ROUTES.sync, async (req, res) => {
    const { forwarder, spoke, input } = await read(req, 'hub', pageListSchema);
    const now = new Date();
    // A Page claimed while the list was on its way is not in it yet.
    const before = new Date(now.getTime() - 2 * SIGNATURE_WINDOW_MS);
    const result = await forwarder.store.syncPages(input.pageIds, spoke, before, now);
    sendJson(res, syncResultSchema, result);
  });

  router.post(FORWARDER_ROUTES.events, async (req, res) => {
    const { input } = await read(req, 'spoke', forwardedEventSchema);
    if (input.type === 'lead') {
      const counts = await takeLeads(deps, [input.lead], req.log);
      req.log.info(counts, 'forwarded meta lead received');
      sendJson(res, forwardedResultSchema, { status: 'done' });
      return;
    }
    const { kind, ...hashes } = input.removal;
    const recorded = await takeRemoval(deps, kind, hashes, req.log);
    const status = recorded.status === 'completed' ? 'done' : 'in_progress';
    sendJson(res, forwardedResultSchema, { status });
  });

  return router;
}
