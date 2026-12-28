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
 *   `meta_rate_limited` with Retry-After; jobs are retried later);
 * - day 15: goes through the per-ad-account limiter (limiter.ts): one call per ad account at a time
 *   across every process (Redis), and the slow-down / back-off above applies only to the key whose
 *   limit Meta reported: the app-wide gate for X-App-Usage, the ad account (or the business's other
 *   calls) for the business-use-case and ad-account headers. A busy ad account never starves others.
 *
 * Tokens travel only in the query string to Meta and are never logged: the logger and Sentry scrub
 * `access_token`, `appsecret_proof`, `input_token`, `code` and `client_secret` from any URL (core
 * logger.ts), and this client never logs URLs or Meta's error text.
 */
import { createHmac } from 'node:crypto';
import { META_GRAPH_ORIGIN, type MetaAppConfig } from './config.js';
import { classifyMetaError, MetaApiError, unavailableError, type MetaErrorInfo } from './errors.js';
import { createMemoryMetaLimiter, type GateUpdate, type MetaRateLimiter } from './limiter.js';
import { streamUpload, type UploadTransport } from './upload.js';
import { readUsage, type MetaUsage, type UsageLevel } from './usage.js';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface MetaClientOptions {
  config: MetaAppConfig;
  /** Injected so tests use recorded responses; production passes the global fetch. */
  fetch: FetchLike;
  /** Day 22: how a large file is sent (`sendFile`). Tests pass their own; default: streamUpload. */
  upload?: UploadTransport;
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
  /**
   * Day 15: the per-ad-account limiter. Production passes the Redis one (shared by the API and every
   * worker); default: one per client, in memory.
   */
  limiter?: MetaRateLimiter;
  /**
   * The business the current call is for (the API and worker pass the request or job context's
   * business), so each business's ad accounts have their own keys. Default: none.
   */
  businessKey?: () => string | undefined;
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

/** With no "come back in" time from Meta, a reached limit closes the gate this long (decay window). */
export const BLOCK_WITHOUT_HINT_MS = 60_000;

/** How long a file may take to reach Meta (`postForm`). */
export const UPLOAD_TIMEOUT_MS = 60_000;

/** `sendFile`: nothing sent or received for this long. */
export const UPLOAD_IDLE_MS = 2 * 60_000;

/** The app-wide limiter key (X-App-Usage). */
export const APP_LIMIT_KEY = 'app';

/** The limiter key of a Graph path: its ad account (`act_{id}…`), else the business's other calls. */
export function limitKeyOf(
  path: string,
  business: string | undefined,
): {
  key: string;
  exclusive: boolean;
} {
  const owner = business ?? 'none';
  const account = /^\/?act_(\d{1,32})(?:\/|$)/.exec(path)?.[1];
  return account === undefined
    ? { key: `${owner}:other`, exclusive: false }
    : { key: `${owner}:act_${account}`, exclusive: true };
}

/** The pause between calls at this usage: 80 % → 0 s … 99 % → about 2 s. */
export function slowDownMsFor(percent: number): number {
  return percent >= SLOW_DOWN_PERCENT
    ? Math.round(((Math.min(percent, 100) - SLOW_DOWN_PERCENT) / 20) * 2_000)
    : 0;
}

/** What one response's usage means for a gate (nothing to change when Meta sent no header). */
function gateUpdateFor(level: UsageLevel, sent: boolean, now: number): GateUpdate {
  if (!sent) return { blockedUntil: 0, nextAt: -1 };
  if (level.maxPercent >= 100 || level.regainSeconds > 0) {
    return {
      blockedUntil: now + Math.max(level.regainSeconds * 1000, BLOCK_WITHOUT_HINT_MS),
      nextAt: 0,
    };
  }
  const pause = slowDownMsFor(level.maxPercent);
  return { blockedUntil: 0, nextAt: pause > 0 ? now + pause : 0 };
}

/** Meta's app-level throttling codes (4, 341: "Application request limit reached"). */
const APP_LIMIT_CODES = new Set([4, 341]);

export interface MetaClient {
  readonly config: MetaAppConfig;
  /**
   * GET a node or edge with a user or system-user token. Day 17: `adAccountId` (Meta's digits) puts a
   * call that is not under `act_{id}/` (the targeting search) in that ad account's line of the limiter.
   */
  get(
    token: string,
    path: string,
    params?: GraphParams,
    options?: { adAccountId?: string },
  ): Promise<unknown>;
  /** Every item of a list edge, following Meta's `after` cursors until `paging.next` is gone. */
  getAll(token: string, path: string, params?: GraphParams): Promise<unknown[]>;
  /** GET with the app access token (`{app-id}|{app-secret}`, server-side only), e.g. debug_token. */
  getAsApp(path: string, params?: GraphParams): Promise<unknown>;
  /** GET without any token (the code exchange sends client_id and client_secret itself). */
  getWithoutToken(path: string, params: GraphParams): Promise<unknown>;
  /**
   * Day 16: POST with a token; `params` go in a form-encoded body. Not retried unless `retry` is true
   * (a timed-out create may have worked: retrying could make a second form). Idempotent writes
   * (e.g. subscribing a Page) pass `retry: true`. Day 19: `adAccountId`, as for `get`.
   */
  post(
    token: string,
    path: string,
    params: GraphParams,
    options?: { retry?: boolean; adAccountId?: string },
  ): Promise<unknown>;
  /**
   * Day 19: DELETE an object with a token, in its ad account's line. Deleting twice changes nothing, so it is
   * retried like a read.
   */
  delete(token: string, path: string, options: { adAccountId: string }): Promise<unknown>;
  /**
   * Day 18: POST with a token as multipart form data, for a file (an ad image). Longer time-out than the
   * other calls; the ad account's line stays closed as long. Never retried here: the caller decides.
   */
  postForm(
    token: string,
    path: string,
    fields: Readonly<Record<string, string>>,
    options?: { timeoutMs?: number },
  ): Promise<unknown>;
  /**
   * Day 22: sends a large file as a stream to the upload address Meta gave for it (videos.ts checks that it
   * is Meta's), the token in a header. It waits while the ad account's or the app's limit is reached, but does
   * NOT hold the ad account's line: an upload takes minutes, and a campaign must be pausable meanwhile. Never
   * retried here.
   */
  sendFile(
    token: string,
    uploadUrl: string,
    file: {
      adAccountId: string;
      offset: number;
      sizeBytes: number;
      body: AsyncIterable<Uint8Array>;
    },
  ): Promise<unknown>;
  /** Day 16: DELETE with the app access token (e.g. removing our app's own Page subscription). */
  deleteAsApp(path: string, params?: GraphParams): Promise<unknown>;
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
  const limiter = options.limiter ?? createMemoryMetaLimiter();
  /** A call cannot outlive its lock: the request times out first. */
  const lockMsFor = (callTimeoutMs: number) => callTimeoutMs + 5_000;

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

  interface Lease {
    scope: { key: string; exclusive: boolean };
    token: string | null;
  }

  /**
   * Waits (within the budget) until the app gate and the call's own gate are open and, for an ad
   * account, its lock is ours. A closed gate longer than the budget fails at once as rate_limited.
   */
  async function acquire(
    scope: { key: string; exclusive: boolean },
    budget: { waitedMs: number },
    lockMs: number,
  ): Promise<Lease> {
    for (;;) {
      const app = await limiter.tryAcquire(APP_LIMIT_KEY, { exclusive: false, lockMs, now: now() });
      const own = app.ok
        ? await limiter.tryAcquire(scope.key, { exclusive: scope.exclusive, lockMs, now: now() })
        : app;
      if (own.ok) return { scope, token: own.token };
      const left = maxWaitMs - budget.waitedMs;
      if (own.reason === 'limited' && own.waitMs > left) {
        throw rateLimited(Math.ceil(own.waitMs / 1000));
      }
      if (own.reason === 'busy' && left <= 0) throw rateLimited(Math.ceil(own.waitMs / 1000));
      // Busy (another call on this ad account): look again soon; limited: wait it out.
      const pause = own.reason === 'busy' ? Math.min(own.waitMs, 200, left) : own.waitMs;
      budget.waitedMs += pause;
      await sleep(pause);
    }
  }

  async function release(lease: Lease, usage: MetaUsage | null, error: MetaErrorInfo | null) {
    const at = now();
    const none = { maxPercent: 0, regainSeconds: 0 };
    const sent = usage?.reported === true;
    const app = gateUpdateFor(usage?.app ?? none, sent, at);
    const own = gateUpdateFor(usage?.scoped ?? none, sent, at);
    if (error?.kind === 'rate_limited') {
      // Meta refused for a limit: close the gate it belongs to, for as long as it said (or a minute).
      const until = at + Math.max((error.retryAfterSeconds ?? 0) * 1000, BLOCK_WITHOUT_HINT_MS);
      const target = error.code !== null && APP_LIMIT_CODES.has(error.code) ? app : own;
      target.blockedUntil = Math.max(target.blockedUntil, until);
    }
    await limiter.release(APP_LIMIT_KEY, null, app, at);
    await limiter.release(lease.scope.key, lease.token, own, at);
  }

  interface Send {
    method: 'GET' | 'POST' | 'DELETE';
    /** Form-encoded (URLSearchParams) or multipart (FormData) body (POST). */
    form?: URLSearchParams | FormData;
    /** Default: the client's. */
    timeoutMs?: number;
    /** Retry on outages and rate limits (default true; false for non-idempotent POSTs). */
    retry: boolean;
  }

  async function once(
    url: string,
    send: Send,
  ): Promise<{ body: unknown; usage: MetaUsage | null }> {
    let response: Response;
    try {
      response = await options.fetch(url, {
        method: send.method,
        headers: {
          Accept: 'application/json',
          // For multipart, fetch writes the header itself (it holds the boundary).
          ...(send.form instanceof URLSearchParams
            ? { 'Content-Type': 'application/x-www-form-urlencoded' }
            : {}),
        },
        ...(send.form === undefined
          ? {}
          : { body: send.form instanceof FormData ? send.form : send.form.toString() }),
        signal: AbortSignal.timeout(send.timeoutMs ?? timeoutMs),
      });
    } catch (error) {
      throw Object.assign(unavailableError(error), { usage: null });
    }
    const usage = readUsage(response.headers);
    options.onUsage?.(usage);
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw Object.assign(unavailableError(error), { usage });
    }
    if (response.ok) return { body, usage };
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
    throw Object.assign(new MetaApiError(info), { usage });
  }

  async function call(
    path: string,
    url: string,
    send: Send = { method: 'GET', retry: true },
    limitPath = path,
  ): Promise<unknown> {
    const scope = limitKeyOf(limitPath, options.businessKey?.());
    const budget = { waitedMs: 0 };
    for (let attempt = 0; ; attempt += 1) {
      const lease = await acquire(scope, budget, lockMsFor(send.timeoutMs ?? timeoutMs));
      let result: { body: unknown; usage: MetaUsage | null } | undefined;
      let failure: unknown;
      try {
        result = await once(url, send);
      } catch (error) {
        failure = error;
      }
      const usage =
        result?.usage ?? (failure as { usage?: MetaUsage | null } | undefined)?.usage ?? null;
      await release(lease, usage, failure instanceof MetaApiError ? failure.info : null);
      if (result !== undefined) return result.body;
      const error = failure;
      if (!(error instanceof MetaApiError)) throw error;
      // A refused write was not made, so a rate limit is safe to retry even for a POST; an outage
      // (timeout) is not: the write may have happened.
      const retryable =
        error.kind === 'rate_limited' || (error.kind === 'unavailable' && send.retry);
      if (!retryable || attempt >= maxRetries) throw error;
      const backoff = backoffBaseMs * 2 ** attempt;
      const hinted = (error.info.retryAfterSeconds ?? 0) * 1000;
      const wait = Math.max(backoff, hinted);
      if (budget.waitedMs + wait > maxWaitMs) throw error;
      budget.waitedMs += wait;
      await sleep(wait);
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

  /** A path outside `act_{id}/` waits in that ad account's line when the caller names it. */
  const lineOf = (path: string, adAccountId: string | undefined) =>
    adAccountId === undefined ? path : `act_${adAccountId}/${path}`;

  const client: MetaClient = {
    config,
    get: (token, path, params = {}, getOptions = {}) =>
      call(path, urlFor(path, params, token), undefined, lineOf(path, getOptions.adAccountId)),
    getAsApp: (path, params = {}) =>
      call(path, urlFor(path, params, `${config.appId}|${config.appSecret}`)),
    getWithoutToken: (path, params) => call(path, urlFor(path, params, null)),
    post: (token, path, params, postOptions = {}) => {
      const form = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) form.set(key, String(value));
      }
      return call(
        path,
        urlFor(path, {}, token),
        { method: 'POST', form, retry: postOptions.retry === true },
        lineOf(path, postOptions.adAccountId),
      );
    },
    delete: (token, path, { adAccountId }) =>
      call(
        path,
        urlFor(path, {}, token),
        { method: 'DELETE', retry: true },
        lineOf(path, adAccountId),
      ),
    postForm: (token, path, fields, formOptions = {}) => {
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      return call(path, urlFor(path, {}, token), {
        method: 'POST',
        form,
        retry: false,
        timeoutMs: formOptions.timeoutMs ?? UPLOAD_TIMEOUT_MS,
      });
    },
    async sendFile(token, uploadUrl, { adAccountId, offset, sizeBytes, body }) {
      const { key } = limitKeyOf(`act_${adAccountId}`, options.businessKey?.());
      const lease = await acquire({ key, exclusive: false }, { waitedMs: 0 }, 0);
      let usage: MetaUsage | null = null;
      let failure: MetaApiError | null = null;
      try {
        const answer = await (options.upload ?? streamUpload)(uploadUrl, {
          headers: {
            Authorization: `OAuth ${token}`,
            offset: String(offset),
            file_size: String(sizeBytes),
            'Content-Type': 'application/octet-stream',
          },
          body,
          contentLength: sizeBytes - offset,
          idleTimeoutMs: UPLOAD_IDLE_MS,
        });
        usage = readUsage(answer.headers);
        options.onUsage?.(usage);
        if (answer.status >= 200 && answer.status < 300) return answer.body;
        const waitSeconds = usage.regainSeconds > 0 ? usage.regainSeconds : null;
        failure = new MetaApiError(classifyMetaError(answer.status, answer.body, waitSeconds));
      } catch (error) {
        failure = unavailableError(error);
      } finally {
        await release(lease, usage, failure?.info ?? null);
      }
      throw failure;
    },
    deleteAsApp: (path, params = {}) =>
      call(path, urlFor(path, params, `${config.appId}|${config.appSecret}`), {
        method: 'DELETE',
        retry: true,
      }),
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
