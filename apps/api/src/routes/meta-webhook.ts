/**
 * Meta's lead webhook (Week 3 plan day 16; D23 "Day 16 results"). Public: no sign-in, no business in
 * the path. Meta's servers call it for the Page object's `leadgen` field.
 *
 *   GET  /api/v1/webhooks/meta   the handshake: hub.mode=subscribe, hub.verify_token, hub.challenge
 *                                → 200 text/plain challenge; a wrong token → 403
 *   POST /api/v1/webhooks/meta   Meta's change notification (JSON) → 200 {}
 *
 * POST, in this order (CLAUDE.md rule 13):
 * 1. X-Hub-Signature-256 is checked first: HMAC-SHA256 of the RAW body (app.ts keeps it as bytes for
 *    this path) with our app secret, constant-time. Bad or missing → 401, nothing read or stored.
 *    A valid signature also exempts the call from the general per-IP limit (webhookIpLimit, day 17).
 * 2. Each `leadgen` change names a Page; `@marketing-os/db/meta-webhooks` turns it into the one
 *    business that receives that Page's leads (the only cross-business read). Unknown or ambiguous
 *    Pages are logged (IDs only) and ignored. On a forwarder hub (day 22, D23) a Page of another
 *    deployment is noted for it instead (IDs only), and the worker passes it on.
 * 3. In that business's context (system actor), the change is stored in webhook_events (unique key:
 *    Meta's retries are ignored) and `meta.lead_process` is queued in the same transaction.
 * 4. 200 straight away: reading the lead from Meta and everything after it happens in the job.
 *
 * Meta's payload carries IDs only (no answers). Logs carry IDs and counts only. A database outage
 * answers 503, so Meta retries (for up to 36 hours) and no lead is lost.
 */
import { timingSafeEqual } from 'node:crypto';
import {
  META_SIGNATURE_HEADER,
  parseLeadgenWebhook,
  verifyWebhookSignature,
  type LeadgenChange,
} from '@marketing-os/connector-meta';
import {
  ForbiddenError,
  getContext,
  ServiceUnavailableError,
  UnauthenticatedError,
  ValidationError,
  type Logger,
} from '@marketing-os/core';
import { asSystemIn } from '@marketing-os/gateway';
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

/** The path app.ts reads as raw bytes (before the JSON parser). */
export const META_WEBHOOK_PATH = '/api/v1/webhooks/meta';
/** Largest body accepted (Meta batches up to 1000 changes of a few hundred bytes). */
export const META_WEBHOOK_BODY_LIMIT = '1mb';

const emptySchema = z.strictObject({});
/** Meta's challenge is a number; we echo only something harmless. */
const CHALLENGE = /^[A-Za-z0-9_-]{1,128}$/;

function notConfigured(): ServiceUnavailableError {
  return new ServiceUnavailableError(
    'The Facebook lead webhook is not set up on this server yet.',
    {
      details: { reason: 'meta_not_configured' },
    },
  );
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function queryText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

const verified = new WeakMap<Request, boolean>();

/**
 * Whether this is a POST to the webhook signed by Meta: HMAC over the raw body with our app secret,
 * in constant time, worked out once per request. Nothing is read from the body.
 */
export function isSignedByMeta(req: Request, hook: RouteDependencies['metaWebhook']): boolean {
  const raw: unknown = req.body;
  // Only this path keeps its body as bytes (app.ts): any other request stops here.
  if (hook === undefined || req.method !== 'POST' || !Buffer.isBuffer(raw)) return false;
  const known = verified.get(req);
  if (known !== undefined) return known;
  const valid = verifyWebhookSignature(raw, req.get(META_SIGNATURE_HEADER), hook.appSecret);
  verified.set(req, valid);
  return valid;
}

/**
 * The general per-IP limit in front of the webhook (day 17): Meta sends a busy form's leads as many
 * calls from a few addresses, so a call with a valid signature never counts and is never 429. The
 * handshake, and calls with a missing or wrong signature, stay limited like every other request.
 */
export function webhookIpLimit(
  hook: RouteDependencies['metaWebhook'],
  limit: RequestHandler,
): RequestHandler {
  return (req, res, next) => {
    if (isSignedByMeta(req, hook)) {
      next();
      return;
    }
    return limit(req, res, next);
  };
}

/** Router for /api/v1/webhooks/meta (public). */
export function metaWebhookRouter(deps: RouteDependencies): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const hook = deps.metaWebhook;
    if (hook === undefined || hook.verifyToken === null) throw notConfigured();
    const mode = queryText(req.query['hub.mode']);
    const token = queryText(req.query['hub.verify_token']);
    const challenge = queryText(req.query['hub.challenge']);
    if (mode !== 'subscribe' || token === null || !sameText(token, hook.verifyToken)) {
      throw new ForbiddenError('The verify token does not match.');
    }
    if (challenge === null || !CHALLENGE.test(challenge)) {
      throw new ValidationError('The challenge is missing or invalid.');
    }
    req.log.info('meta webhook verified');
    res.status(200).type('text/plain').send(challenge);
  });

  router.post('/', async (req, res) => {
    const hook = deps.metaWebhook;
    const leads = deps.metaLeads;
    if (hook === undefined || leads === undefined) throw notConfigured();
    const raw: unknown = req.body;
    if (!Buffer.isBuffer(raw) || !isSignedByMeta(req, hook)) {
      req.log.warn('meta webhook signature rejected');
      throw new UnauthenticatedError('The signature is invalid.');
    }
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ValidationError('The body is not JSON.');
    }
    const changes = parseLeadgenWebhook(body);
    if (changes === null) {
      // Signed by Meta but not a Page change we use: accepted, so Meta does not retry it.
      req.log.info({ outcome: 'not_leadgen' }, 'meta webhook ignored');
      sendJson(res, emptySchema, {});
      return;
    }

    const counts = await takeLeads(deps, changes, req.log);
    req.log.info({ changes: changes.length, ...counts }, 'meta webhook received');
    sendJson(res, emptySchema, {});
  });

  return router;
}

/** Steps 2 and 3 for leads whose sender is checked: Meta, or the hub of a shared Meta app (forwarder.ts). */
export async function takeLeads(
  deps: RouteDependencies,
  changes: readonly LeadgenChange[],
  log: Logger,
): Promise<{ queued: number; duplicate: number; ignored: number; forwarded: number }> {
  const hook = deps.metaWebhook;
  if (hook === undefined) throw notConfigured();
  const hub = deps.forwarder?.mode === 'hub' ? deps.forwarder : undefined;
  const routeOf = async (pageId: string) => {
    const spoke = (await hub?.store.spokeOfPage(pageId)) ?? null;
    return spoke === null ? hook.store.resolveLeadPage(pageId) : { kind: 'spoke' as const, spoke };
  };
  const requestId = getContext().requestId;
  const routes = new Map<string, Awaited<ReturnType<typeof routeOf>>>();
  const elsewhere: { spoke: string; lead: LeadgenChange }[] = [];
  const counts = { queued: 0, duplicate: 0, ignored: 0, forwarded: 0 };
  for (const change of changes) {
    const route = routes.get(change.pageId) ?? (await routeOf(change.pageId));
    routes.set(change.pageId, route);
    if (route.kind === 'spoke') elsewhere.push({ spoke: route.spoke, lead: change });
    else if (route.kind === 'business') {
      const outcome = await accept(deps, route.businessId, requestId, change);
      counts[outcome] += 1;
    } else {
      counts.ignored += 1;
      // IDs only: a Page that sends leads to no business here (or, never expected, to two).
      log.warn(
        { pageId: change.pageId, metaLeadId: change.leadId, outcome: route.kind },
        'meta lead for a Page no business receives: ignored',
      );
    }
  }
  if (hub !== undefined) {
    counts.forwarded = await hub.store.addLeads(elsewhere);
    counts.duplicate += elsewhere.length - counts.forwarded;
  }
  return counts;
}

function accept(
  deps: RouteDependencies,
  businessId: string,
  requestId: string,
  change: LeadgenChange,
): Promise<'queued' | 'duplicate'> {
  const leads = deps.metaLeads;
  if (leads === undefined) throw notConfigured();
  return asSystemIn(deps.database, businessId, requestId, () => leads.accept(change));
}
