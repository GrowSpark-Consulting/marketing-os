/**
 * Rate limits by user and by IP (CLAUDE.md rule 14), backed by Redis so every API instance shares
 * the counters. Fixed window per key.
 *
 * Two layers:
 * - **General limits** on every API route (day 7): by IP before sign-in (so token checks and user
 *   syncs are limited too), by user after it. Abuse protection, not business plans. If the store
 *   cannot be reached they let the request through and log a warning (fail open): Redis being down
 *   must not take the whole API down; /ready already reports it.
 * - **Sensitive-route limits** (`rateLimit` with `RATE_LIMITS`): what sends email, costs us money, calls Meta or
 *   writes files. They fail closed (503) when the store is down.
 *
 * req.ip is the client address: behind Render's load balancer the API sets Express's 'trust proxy'
 * to TRUST_PROXY_HOPS (config), so X-Forwarded-For is read only as far as our own proxies go and a
 * client cannot choose its own IP by sending that header.
 */
import { RateLimitedError, ServiceUnavailableError } from '@marketing-os/core';
import type { Request, RequestHandler, Response } from 'express';
import { authOf } from './auth-state.js';

export interface RateLimitHit {
  /** Hits in the current window, including this one. */
  count: number;
  /** Milliseconds until the window resets. */
  resetMs: number;
}

export interface RateLimitStore {
  hit(key: string, windowMs: number): Promise<RateLimitHit>;
}

export interface RateLimitRule {
  /** Short name used in the Redis key, e.g. "invitation-create". */
  name: string;
  windowMs: number;
  maxPerUser: number;
  maxPerIp: number;
}

/** Limits of single routes (platform abuse protection, not business plans). */
export const RATE_LIMITS = {
  /** Creating a business (Week 10): each gets an AI allowance that we pay for. */
  businessCreate: {
    name: 'business-create',
    windowMs: 60 * 60 * 1000,
    maxPerUser: 20,
    maxPerIp: 60,
  },
  invitationCreate: {
    name: 'invitation-create',
    windowMs: 60 * 60 * 1000,
    maxPerUser: 30,
    maxPerIp: 60,
  },
  invitationAccept: {
    name: 'invitation-accept',
    windowMs: 15 * 60 * 1000,
    maxPerUser: 10,
    maxPerIp: 30,
  },
  /** Start and complete of Connect with Facebook (day 13): each calls Meta or makes a state. */
  metaConnect: {
    name: 'meta-connect',
    windowMs: 15 * 60 * 1000,
    maxPerUser: 20,
    maxPerIp: 40,
  },
  /** Refresh of the Meta assets (day 13): a job that reads Meta for every asset. */
  metaRefresh: {
    name: 'meta-refresh',
    windowMs: 60 * 60 * 1000,
    maxPerUser: 20,
    maxPerIp: 40,
  },
  /** Lead forms (day 16): create, read from the Page, Page lead subscription; each calls Meta. */
  metaLeadForms: {
    name: 'meta-lead-forms',
    windowMs: 60 * 60 * 1000,
    maxPerUser: 60,
    maxPerIp: 120,
  },
  /** Targeting search and audience estimate of the campaign wizard (day 17): search as you type. */
  metaTargeting: {
    name: 'meta-targeting',
    windowMs: 60 * 1000,
    maxPerUser: 60,
    maxPerIp: 180,
  },
  /** Saving a wizard step (day 17): may look places and interests up at Meta. */
  campaignDraftSave: {
    name: 'campaign-draft-save',
    windowMs: 60 * 1000,
    maxPerUser: 60,
    maxPerIp: 180,
  },
  /** Submit, retry, delete and payment check of a campaign (day 19): each is work at Meta. */
  campaignPublish: {
    name: 'campaign-publish',
    windowMs: 60 * 1000,
    maxPerUser: 20,
    maxPerIp: 60,
  },
  /** Contact imports, exports and the files of one person (Week 10): each writes a file and is a job or a long read. */
  contactFiles: {
    name: 'contact-files',
    windowMs: 60 * 60 * 1000,
    maxPerUser: 60,
    maxPerIp: 180,
  },
  /** Pause and pause all (day 20): generous, a pause stops spending. */
  campaignPause: {
    name: 'campaign-pause',
    windowMs: 60 * 1000,
    maxPerUser: 60,
    maxPerIp: 180,
  },
} as const satisfies Record<string, RateLimitRule>;

/** General limits on every API route except /health and /ready (requests per minute). */
export interface GeneralRateLimits {
  perIpPerMinute: number;
  perUserPerMinute: number;
}

/**
 * Default general limits. Per IP is higher than per user because an office or mobile network can put
 * several users behind one address.
 */
export const GENERAL_RATE_LIMITS: GeneralRateLimits = {
  perIpPerMinute: 600,
  perUserPerMinute: 300,
};

const MINUTE_MS = 60_000;

function refuse(res: Response, over: readonly RateLimitHit[]): never {
  const resetMs = Math.max(...over.map((hit) => hit.resetMs));
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(resetMs / 1000))));
  throw new RateLimitedError();
}

function clientIp(req: Request): string {
  return req.ip ?? 'unknown';
}

/** Sensitive routes: per user and per IP, fail closed. Must run after authenticate. */
export function rateLimit(store: RateLimitStore, rule: RateLimitRule): RequestHandler {
  return async (req, res, next) => {
    const { userId } = authOf(req);
    const ip = clientIp(req);
    let hits: [RateLimitHit, RateLimitHit];
    try {
      hits = await Promise.all([
        store.hit(`rl:${rule.name}:user:${userId}`, rule.windowMs),
        store.hit(`rl:${rule.name}:ip:${ip}`, rule.windowMs),
      ]);
    } catch (error) {
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
    const [byUser, byIp] = hits;
    const over = [
      byUser.count > rule.maxPerUser ? byUser : undefined,
      byIp.count > rule.maxPerIp ? byIp : undefined,
    ].filter((hit) => hit !== undefined);
    if (over.length > 0) refuse(res, over);
    next();
  };
}

/** One general limit (fail open). `keyOf` names the counter for this request. */
function generalLimit(
  store: RateLimitStore,
  max: number,
  keyOf: (req: Request) => string,
): RequestHandler {
  return async (req, res, next) => {
    let hit: RateLimitHit;
    try {
      hit = await store.hit(keyOf(req), MINUTE_MS);
    } catch (error) {
      // Fail open (see the file comment). The error object holds no request data.
      req.log.warn({ err: error }, 'rate-limit store unavailable; general limit skipped');
      next();
      return;
    }
    if (hit.count > max) refuse(res, [hit]);
    next();
  };
}

/** General limit by client IP. Runs before sign-in. */
export function ipRateLimit(store: RateLimitStore, limits: GeneralRateLimits): RequestHandler {
  return generalLimit(store, limits.perIpPerMinute, (req) => `rl:api:ip:${clientIp(req)}`);
}

/** General limit by signed-in user. Must run after authenticate. */
export function userRateLimit(store: RateLimitStore, limits: GeneralRateLimits): RequestHandler {
  return generalLimit(store, limits.perUserPerMinute, (req) => `rl:api:user:${authOf(req).userId}`);
}

/** In-memory store for tests and single-process tools. Not shared between instances. */
export function createMemoryRateLimitStore(now: () => number = Date.now): RateLimitStore {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return {
    hit(key, windowMs) {
      const t = now();
      let entry = windows.get(key);
      if (entry === undefined || entry.resetAt <= t) {
        entry = { count: 0, resetAt: t + windowMs };
        windows.set(key, entry);
      }
      entry.count += 1;
      return Promise.resolve({ count: entry.count, resetMs: entry.resetAt - t });
    },
  };
}
