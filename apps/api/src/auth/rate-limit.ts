/**
 * Rate limits by user and by IP (CLAUDE.md rule 14), backed by Redis so every API instance shares
 * the counters. Fixed window per key. If the store cannot be reached the request is refused with
 * 503 (fail closed): these limits protect invitation and accept routes.
 *
 * Note: req.ip is the socket address until 'trust proxy' is set for Render (day 7 TODO).
 */
import { RateLimitedError, ServiceUnavailableError } from '@marketing-os/core';
import type { RequestHandler } from 'express';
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

/** Limits for the day 3 routes (platform abuse protection, not business plans). */
export const RATE_LIMITS = {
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
} as const satisfies Record<string, RateLimitRule>;

/** Must run after authenticate. */
export function rateLimit(store: RateLimitStore, rule: RateLimitRule): RequestHandler {
  return async (req, res, next) => {
    const { userId } = authOf(req);
    const ip = req.ip ?? 'unknown';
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
    if (over.length > 0) {
      const resetMs = Math.max(...over.map((hit) => hit.resetMs));
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(resetMs / 1000))));
      throw new RateLimitedError();
    }
    next();
  };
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
