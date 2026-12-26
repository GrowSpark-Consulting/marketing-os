/**
 * One request line per ad account (Week 3 plan day 15; D23, day 15 section). Free: no BullMQ Pro
 * "groups" (paid); a small Redis-based gate and lock per key instead.
 *
 * Every Meta call goes through two keys:
 * - `app`: Meta's app-wide limit (X-App-Usage). Shared by every business: when it is reached, all
 *   calls wait. A gate only (no lock).
 * - the call's own key: `{business}:act_{id}` for calls about an ad account (`act_…` paths), else
 *   `{business}:other`. The ad account key is a gate AND a lock: one call per ad account at a time,
 *   across the API and every worker process. Meta's business-use-case and ad-account usage headers
 *   on that call move only that key's gate, so one busy ad account waits alone and never starves the
 *   others (different keys never wait for each other).
 *
 * A gate is two times: `blocked` (Meta said the limit is reached: nothing before it) and `next`
 * (usage is high: the next call no earlier than it, spreading calls out). Calls that would have to
 * wait longer than the client's budget fail at once as `rate_limited` with `retryAfterSeconds`:
 * the API answers 503 `meta_rate_limited` with Retry-After, and jobs are retried later by BullMQ.
 *
 * The Redis limiter keeps the gates and locks in Redis (two Lua scripts, atomic), so every process
 * sees the same state; locks expire on their own (`lockMs`) if a process dies mid-call. If Redis
 * cannot be reached it falls back to a per-process memory limiter (it never blocks Meta calls
 * because of our own outage). The memory limiter is also the default (tests, a client without
 * Redis).
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';

export type AcquireResult =
  | { ok: true; token: string | null }
  /** `limited`: the gate is closed; `busy`: another call on this ad account is running. */
  | { ok: false; waitMs: number; reason: 'limited' | 'busy' };

export interface GateUpdate {
  /** Nothing before this time (epoch ms); 0: unchanged. Only ever moves later. */
  blockedUntil: number;
  /** The next call no earlier than this (epoch ms); 0: no pause; -1: unchanged. */
  nextAt: number;
}

export interface MetaRateLimiter {
  /** Starts a call on `key` if its gate is open (and, when `exclusive`, takes its lock). */
  tryAcquire(
    key: string,
    options: { exclusive: boolean; lockMs: number; now: number },
  ): Promise<AcquireResult>;
  /** Ends a call: frees the lock (if `token`) and records what Meta said for the key. */
  release(key: string, token: string | null, update: GateUpdate, now: number): Promise<void>;
}

/** Gates are kept this long after their last change (then they are open anyway). */
const KEEP_MS = 60 * 60 * 1000;

interface MemoryGate {
  blocked: number;
  next: number;
  lock: { token: string; until: number } | null;
}

/** One process's gates and locks (tests, a client without Redis, the Redis fallback). */
export function createMemoryMetaLimiter(): MetaRateLimiter {
  const gates = new Map<string, MemoryGate>();
  const gateOf = (key: string): MemoryGate => {
    let gate = gates.get(key);
    if (gate === undefined) {
      gate = { blocked: 0, next: 0, lock: null };
      gates.set(key, gate);
    }
    return gate;
  };
  return {
    tryAcquire(key, { exclusive, lockMs, now }) {
      const gate = gateOf(key);
      const open = Math.max(gate.blocked, gate.next);
      if (open > now) return Promise.resolve({ ok: false, waitMs: open - now, reason: 'limited' });
      if (!exclusive) return Promise.resolve({ ok: true, token: null });
      if (gate.lock !== null && gate.lock.until > now) {
        return Promise.resolve({ ok: false, waitMs: gate.lock.until - now, reason: 'busy' });
      }
      const token = randomUUID();
      gate.lock = { token, until: now + lockMs };
      return Promise.resolve({ ok: true, token });
    },
    release(key, token, update) {
      const gate = gateOf(key);
      if (token !== null && gate.lock?.token === token) gate.lock = null;
      if (update.blockedUntil > gate.blocked) gate.blocked = update.blockedUntil;
      if (update.nextAt >= 0) gate.next = update.nextAt;
      return Promise.resolve();
    },
  };
}

// ---- Redis -----------------------------------------------------------------------------------------

/** KEYS: gate hash, lock. ARGV: now, exclusive (1/0), lockMs, token. → { 0, 0 } | { 1, wait } | { 2, wait } */
const ACQUIRE = `
local now = tonumber(ARGV[1])
local blocked = tonumber(redis.call('HGET', KEYS[1], 'blocked') or '0')
local nextAt = tonumber(redis.call('HGET', KEYS[1], 'next') or '0')
local open = math.max(blocked, nextAt)
if open > now then return { 1, open - now } end
if ARGV[2] == '1' then
  if not redis.call('SET', KEYS[2], ARGV[4], 'NX', 'PX', ARGV[3]) then
    local ttl = redis.call('PTTL', KEYS[2])
    if ttl < 0 then ttl = 100 end
    return { 2, ttl }
  end
end
return { 0, 0 }
`;

/** KEYS: gate hash, lock. ARGV: token ('' = none), blockedUntil (0 = unchanged), nextAt (-1 = unchanged), keepMs. */
const RELEASE = `
if ARGV[1] ~= '' and redis.call('GET', KEYS[2]) == ARGV[1] then redis.call('DEL', KEYS[2]) end
local blocked = tonumber(ARGV[2])
if blocked > 0 then
  local current = tonumber(redis.call('HGET', KEYS[1], 'blocked') or '0')
  if blocked > current then redis.call('HSET', KEYS[1], 'blocked', ARGV[2]) end
end
if tonumber(ARGV[3]) >= 0 then redis.call('HSET', KEYS[1], 'next', ARGV[3]) end
if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[4]) end
return 1
`;

/** What the Redis limiter needs from a client: EVAL (ioredis's `eval` fits). */
export interface LimiterRedis {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export interface RedisMetaLimiterOptions {
  redis: LimiterRedis;
  /** Key prefix. Default `meta-limit`; tests use their own. */
  prefix?: string;
  /** Called when Redis fails and the memory fallback is used (metadata only, never a key's value). */
  onError?: (error: unknown) => void;
}

export function createRedisMetaLimiter(options: RedisMetaLimiterOptions): MetaRateLimiter {
  const prefix = options.prefix ?? 'meta-limit';
  const fallback = createMemoryMetaLimiter();
  // The hash tag keeps a key's gate and lock in one slot (a Redis cluster would need it).
  const keysOf = (key: string) => [`${prefix}:{${key}}`, `${prefix}:{${key}}:lock`] as const;
  const fail = (error: unknown) => {
    options.onError?.(error);
  };

  return {
    async tryAcquire(key, opts) {
      const token = opts.exclusive ? randomUUID() : '';
      const [gate, lock] = keysOf(key);
      let result: unknown;
      try {
        result = await options.redis.eval(
          ACQUIRE,
          2,
          gate,
          lock,
          String(opts.now),
          opts.exclusive ? '1' : '0',
          String(opts.lockMs),
          token,
        );
      } catch (error) {
        fail(error);
        return fallback.tryAcquire(key, opts);
      }
      const [code, wait] = Array.isArray(result) ? (result as unknown[]) : [];
      if (code === 0) return { ok: true, token: opts.exclusive ? token : null };
      if ((code === 1 || code === 2) && typeof wait === 'number') {
        return { ok: false, waitMs: Math.max(1, wait), reason: code === 1 ? 'limited' : 'busy' };
      }
      fail(new Error('Unexpected limiter script result.'));
      return fallback.tryAcquire(key, opts);
    },

    async release(key, token, update, now) {
      const [gate, lock] = keysOf(key);
      const keepMs = Math.max(KEEP_MS, update.blockedUntil - now + KEEP_MS);
      try {
        await options.redis.eval(
          RELEASE,
          2,
          gate,
          lock,
          token ?? '',
          String(update.blockedUntil),
          String(update.nextAt),
          String(Math.round(keepMs)),
        );
      } catch (error) {
        fail(error);
        await fallback.release(key, token, update, now);
      }
    },
  };
}

/**
 * A Redis limiter with its own connection (API and worker), failing fast while Redis is down (the
 * memory fallback is used meanwhile). `close()` on shutdown.
 */
export function connectRedisMetaLimiter(
  redisUrl: string,
  onError?: (error: unknown) => void,
): MetaRateLimiter & { close(): Promise<void> } {
  const client = new Redis(redisUrl, {
    connectTimeout: 2000,
    commandTimeout: 1000,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
  });
  let reported = false;
  client.on('error', (error) => {
    if (!reported) onError?.(error);
    reported = true;
  });
  client.on('ready', () => {
    reported = false;
  });
  const limiter = createRedisMetaLimiter({
    redis: {
      eval: (script, numKeys, ...args) => client.eval(script, numKeys, ...args),
    },
    ...(onError === undefined ? {} : { onError }),
  });
  return {
    ...limiter,
    async close() {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    },
  };
}
