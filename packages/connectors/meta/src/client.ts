/**
 * The Graph API client (Week 2 plan day 13, Week 3 plan day 15; D23). Every call:
 *
 * - goes to `https://graph.facebook.com/{pinned version}/…` (config.ts);
 * - carries `appsecret_proof`, the HMAC-SHA256 of the access token keyed with the app secret, hex
 *   (Graph API "Securing requests"; "Require App Secret" is on in the Meta app);
 * - has a timeout (default 10 s) and is retried at most twice when Meta is down or asks us to slow
 *   down, with exponential back-off, never waiting longer than `maxWaitMs` in total;
 * - reads Meta's usage headers (usage.ts): above 80 % it slows down; at 100 % (or when Meta says how
 *   long) it stops calling until access is back, and a call that would have to wait longer than
 *   `maxWaitMs` fails at once as `rate_limited` with `retryAfterSeconds` (the API answers 503
 *   `meta_rate_limited` with Retry-After; jobs are retried later).
 *
 * Tokens travel only in the query string to Meta and are never logged: the logger and Sentry scrub
 * `access_token`, `appsecret_proof`, `input_token`, `code` and `client_secret` from any URL (core
 * logger.ts), and this client never logs URLs or Meta's error text.
 *
 * TODO(day 15): one queue per ad account so a busy client cannot starve others (Week 3 plan).
 */
import { createHmac } from 'node:crypto';
import { META_GRAPH_ORIGIN, type MetaAppConfig } from './config.js';
import { classifyMetaError, MetaApiError, unavailableError } from './errors.js';
import { readUsage, type MetaUsage } from './usage.js';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface MetaClientOptions {
  config: MetaAppConfig;
  /** Injected so tests use recorded responses; production passes the global fetch. */
  fetch: FetchLike;
  timeoutMs?: number;
  /** Longest total wait (back-off and usage pauses) inside one call. Default 8 s. */
  maxWaitMs?: number;
  maxRetries?: number;
  /** First back-off step; doubled on each retry. Default 1 s. */
  backoffBaseMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Called after every response with Meta's usage (metrics, tests). */
  onUsage?: (usage: MetaUsage) => void;
}

export type GraphParams = Readonly<Record<string, string | number | boolean | undefined>>;

/** One page of a list edge: `{ data, paging: { cursors: { before, after }, next, previous } }`. */
interface GraphPage {
  data?: unknown;
  paging?: { cursors?: { after?: unknown }; next?: unknown };
}

/** The most pages read from one edge, so a provider bug can never loop forever. */
export const MAX_PAGES = 100;

/** Usage percentage above which we pause briefly between calls. */
export const SLOW_DOWN_PERCENT = 80;

export interface MetaClient {
  readonly config: MetaAppConfig;
  /** GET a node or edge with a user or system-user token. */
  get(token: string, path: string, params?: GraphParams): Promise<unknown>;
  /** Every item of a list edge, following Meta's `after` cursors until `paging.next` is gone. */
  getAll(token: string, path: string, params?: GraphParams): Promise<unknown[]>;
  /** GET with the app access token (`{app-id}|{app-secret}`, server-side only), e.g. debug_token. */
  getAsApp(path: string, params?: GraphParams): Promise<unknown>;
  /** GET without any token (the code exchange sends client_id and client_secret itself). */
  getWithoutToken(path: string, params: GraphParams): Promise<unknown>;
}

export function appsecretProof(token: string, appSecret: string): string {
  return createHmac('sha256', appSecret).update(token).digest('hex');
}

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

export function createMetaClient(options: MetaClientOptions): MetaClient {
  const { config } = options;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxWaitMs = options.maxWaitMs ?? 8_000;
  const maxRetries = options.maxRetries ?? 2;
  const backoffBaseMs = options.backoffBaseMs ?? 1_000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? realSleep;

  /** No call before this time (Meta said the limit is reached). */
  let blockedUntil = 0;
  /** Short pause before the next call while usage is high. */
  let slowDownMs = 0;

  function rateLimited(retryAfterSeconds: number): MetaApiError {
    return new MetaApiError({
      kind: 'rate_limited',
      httpStatus: null,
      code: null,
      subcode: null,
      fbtraceId: null,
      tokenProblem: null,
      retryAfterSeconds,
    });
  }

  function noteUsage(usage: MetaUsage): void {
    options.onUsage?.(usage);
    if (usage.maxPercent >= 100 || usage.regainSeconds > 0) {
      const waitMs = Math.max(usage.regainSeconds * 1000, 60_000);
      blockedUntil = Math.max(blockedUntil, now() + waitMs);
      slowDownMs = 0;
    } else if (usage.maxPercent >= SLOW_DOWN_PERCENT) {
      // 80 % → 0 s … 99 % → about 2 s between calls.
      slowDownMs = Math.round(((usage.maxPercent - SLOW_DOWN_PERCENT) / 20) * 2_000);
    } else {
      slowDownMs = 0;
    }
  }

  async function waitForAccess(budget: { waitedMs: number }): Promise<void> {
    const blockedMs = blockedUntil - now();
    if (blockedMs > 0) {
      if (budget.waitedMs + blockedMs > maxWaitMs) throw rateLimited(Math.ceil(blockedMs / 1000));
      budget.waitedMs += blockedMs;
      await sleep(blockedMs);
    }
    if (slowDownMs > 0) {
      const pause = Math.min(slowDownMs, Math.max(0, maxWaitMs - budget.waitedMs));
      budget.waitedMs += pause;
      if (pause > 0) await sleep(pause);
    }
  }

  async function once(url: string): Promise<unknown> {
    let response: Response;
    try {
      response = await options.fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw unavailableError(error);
    }
    const usage = readUsage(response.headers);
    noteUsage(usage);
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw unavailableError(error);
    }
    if (response.ok) return body;
    const retryAfter = Number(response.headers.get('retry-after'));
    const info = classifyMetaError(
      response.status,
      body,
      Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter
        : usage.regainSeconds > 0
          ? usage.regainSeconds
          : null,
    );
    if (info.kind === 'rate_limited' && info.retryAfterSeconds === null) {
      // Meta did not say how long: block for a minute (decay window) so the next calls back off too.
      blockedUntil = Math.max(blockedUntil, now() + 60_000);
    }
    throw new MetaApiError(info);
  }

  async function call(url: string): Promise<unknown> {
    const budget = { waitedMs: 0 };
    for (let attempt = 0; ; attempt += 1) {
      await waitForAccess(budget);
      try {
        return await once(url);
      } catch (error) {
        if (!(error instanceof MetaApiError)) throw error;
        const retryable = error.kind === 'unavailable' || error.kind === 'rate_limited';
        if (!retryable || attempt >= maxRetries) throw error;
        const backoff = backoffBaseMs * 2 ** attempt;
        const hinted = (error.info.retryAfterSeconds ?? 0) * 1000;
        const wait = Math.max(backoff, hinted);
        if (budget.waitedMs + wait > maxWaitMs) throw error;
        budget.waitedMs += wait;
        await sleep(wait);
      }
    }
  }

  function urlFor(path: string, params: GraphParams, token: string | null): string {
    if (!/^[A-Za-z0-9_./-]+$/.test(path) || path.includes('..')) {
      throw new Error('Invalid Graph API path.');
    }
    const url = new URL(
      `${META_GRAPH_ORIGIN}/${config.graphApiVersion}/${path.replace(/^\/+/, '')}`,
    );
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    if (token !== null) {
      url.searchParams.set('access_token', token);
      url.searchParams.set('appsecret_proof', appsecretProof(token, config.appSecret));
    }
    return url.toString();
  }

  const client: MetaClient = {
    config,
    get: (token, path, params = {}) => call(urlFor(path, params, token)),
    getAsApp: (path, params = {}) =>
      call(urlFor(path, params, `${config.appId}|${config.appSecret}`)),
    getWithoutToken: (path, params) => call(urlFor(path, params, null)),
    async getAll(token, path, params = {}) {
      const items: unknown[] = [];
      let after: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const body = (await client.get(token, path, {
          ...params,
          ...(after === undefined ? {} : { after }),
        })) as GraphPage;
        if (Array.isArray(body.data)) items.push(...(body.data as unknown[]));
        // Meta: stop when `next` is gone (an empty page may still have one); follow the `after` cursor
        // with our own URL, so every page also carries appsecret_proof.
        const next = body.paging?.next;
        const cursor = body.paging?.cursors?.after;
        if (typeof next !== 'string' || typeof cursor !== 'string' || cursor === after) {
          return items;
        }
        after = cursor;
      }
      return items;
    },
  };
  return client;
}
