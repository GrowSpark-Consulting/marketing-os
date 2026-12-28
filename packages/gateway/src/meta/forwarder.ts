/**
 * The forwarder of the shared Meta app (day 22; D23 "Forwarder"). One Meta app has one address for its events,
 * but serves several deployments: the hub (GrowSpark's own) receives them and passes each one on.
 *
 *   spoke → hub    POST /api/v1/forwarder/pages/{claim,release,sync}    which Pages the spoke has
 *   hub → spoke    POST /api/v1/forwarder/events                        a lead to its one spoke, a removal to all
 *
 * Every call is signed with the spoke's secret (packages/core, forwarder.ts). It carries IDs only: no lead
 * answers, and Meta's user ID only as a hash. What the hub's own businesses receive never leaves the process.
 *
 * Here: what is said (the schemas), the spoke's calls, and the two timers of the worker. The work has no
 * business, so like the outbox relay it runs on a timer, not as a job.
 */
import type { KeyObject } from 'node:crypto';
import {
  ServiceUnavailableError,
  signForwarderCall,
  type ErrorReporter,
  type ForwarderCall,
  type ForwarderSpoke,
  type Logger,
} from '@marketing-os/core';
import { z } from 'zod';

// ---- What is said ----------------------------------------------------------------------------------------

export const FORWARDER_PATH = '/api/v1/forwarder';
export const FORWARDER_ROUTES = {
  events: '/events',
  claim: '/pages/claim',
  release: '/pages/release',
  sync: '/pages/sync',
} as const;

const metaId = z.string().regex(/^\d{1,32}$/);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
export const forwardedEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('lead'),
    lead: z.strictObject({
      leadId: metaId,
      pageId: metaId,
      formId: metaId.nullable(),
      adId: metaId.nullable(),
      createdTime: z.number().int().nonnegative().nullable(),
    }),
  }),
  z.strictObject({
    type: z.literal('removal'),
    removal: z.strictObject({
      kind: z.enum(['deauthorize', 'data_deletion']),
      requestHash: hash,
      userHash: hash,
    }),
  }),
]);
export type ForwardedEvent = z.infer<typeof forwardedEventSchema>;
/** `in_progress`: taken, still at it. The hub asks again by sending the same event. */
export const forwardedResultSchema = z.object({ status: z.enum(['done', 'in_progress']) });

export const claimPageSchema = z.strictObject({ pageId: metaId });
export const pageListSchema = z.strictObject({ pageIds: z.array(metaId).max(5000) });
export const syncResultSchema = z.object({ conflicts: z.array(metaId) });

export type ForwarderFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The other side did not answer as it should. `code` is short and says nothing of the answer itself. */
class CallFailed extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'CallFailed';
  }
}

async function call<T>(
  fetch: ForwarderFetch,
  origin: string,
  key: KeyObject,
  { spoke, route }: Pick<ForwarderCall, 'spoke' | 'route'>,
  payload: unknown,
  answer: z.ZodType<T>,
  timeoutMs: number,
): Promise<T> {
  const body = Buffer.from(JSON.stringify(payload));
  let response: Response;
  let json: unknown;
  try {
    response = await fetch(`${origin}${FORWARDER_PATH}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...signForwarderCall(key, { spoke, route, body }, new Date()),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    json = await response.json().catch(() => undefined);
  } catch (error) {
    throw new CallFailed((error as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
  if (response.status !== 200) throw new CallFailed(`http_${String(response.status)}`);
  const parsed = answer.safeParse(json);
  if (!parsed.success) throw new CallFailed('unclear_answer');
  return parsed.data;
}

// ---- A spoke: which Pages it has ---------------------------------------------------------------------------

export interface ForwarderHub {
  /** Before a Page's leads are turned on. The hub not answering is a 503: nothing is turned on on a guess. */
  claimPage(pageId: string): Promise<'claimed' | 'taken'>;
  /** Best effort: the regular sync tells the hub what this call could not. */
  releasePages(pageIds: readonly string[]): Promise<void>;
  syncPages(pageIds: readonly string[]): Promise<{ conflicts: string[] }>;
}

export function createForwarderHub(options: {
  hubUrl: string;
  name: string;
  key: KeyObject;
  fetch?: ForwarderFetch;
}): ForwarderHub {
  const fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const say = <T>(route: string, payload: unknown, answer: z.ZodType<T>, timeoutMs = 5000) =>
    call(
      fetch,
      options.hubUrl,
      options.key,
      { spoke: options.name, route },
      payload,
      answer,
      timeoutMs,
    );
  return {
    async claimPage(pageId) {
      try {
        await say(FORWARDER_ROUTES.claim, { pageId }, z.object({}));
        return 'claimed';
      } catch (error) {
        if (!(error instanceof CallFailed)) throw error;
        if (error.code === 'http_409') return 'taken';
        throw new ServiceUnavailableError(
          'Marketing OS could not check whether this Page is used elsewhere. Try again shortly.',
          { cause: error },
        );
      }
    },
    async releasePages(pageIds) {
      if (pageIds.length === 0) return;
      await say(FORWARDER_ROUTES.release, { pageIds }, z.object({})).catch((error: unknown) => {
        if (!(error instanceof CallFailed)) throw error;
      });
    },
    syncPages: (pageIds) => say(FORWARDER_ROUTES.sync, { pageIds }, syncResultSchema, 60_000),
  };
}

// ---- The worker's timers -----------------------------------------------------------------------------------

export interface ForwarderTimer {
  /** One pass; exported for tests. Never throws. */
  runOnce(): Promise<void>;
  start(): void;
  /** Stops the timer and waits for a running pass. */
  stop(): Promise<void>;
}

function every(intervalMs: number, pass: () => Promise<void>): ForwarderTimer {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  const runOnce = () =>
    (running ??= pass().finally(() => {
      running = undefined;
    }));
  return {
    runOnce,
    start() {
      const loop = () =>
        void runOnce().finally(() => {
          if (!stopped) timer = setTimeout(loop, intervalMs);
        });
      loop();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}

export const PAGE_SYNC_INTERVAL_MS = 15 * 60 * 1000;

/** A spoke: tells the hub regularly which Pages it has, so that a lost release or a new hub mends itself. */
export function createForwarderPageSync(options: {
  hub: Pick<ForwarderHub, 'syncPages'>;
  store: { subscribedPages(): Promise<string[]> };
  logger: Logger;
}): ForwarderTimer {
  const logger = options.logger.child({ component: 'forwarder-pages' });
  return every(PAGE_SYNC_INTERVAL_MS, async () => {
    try {
      const pageIds = await options.store.subscribedPages();
      const { conflicts } = await options.hub.syncPages(pageIds);
      logger.info({ pages: pageIds.length }, 'pages told to the hub');
      if (conflicts.length > 0) {
        logger.error(
          { pageIds: conflicts },
          'pages linked on another deployment too: no lead events',
        );
      }
    } catch (error) {
      logger.warn({ err: error }, 'the hub was not told which pages are here; tried again later');
    }
  });
}

/** As much as Meta itself does (36 hours) and a little more; the spoke's own check finds the lead anyway. */
export const LEAD_GIVE_UP_MS = 2 * 24 * 60 * 60 * 1000;
export const REMOVAL_GIVE_UP_MS = 14 * 24 * 60 * 60 * 1000;
const DONE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const FAILED_KEPT_MS = 90 * 24 * 60 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000;
const BATCH = 20;
/** 5 s, 10 s, 20 s … 15 minutes. */
export const nextAttemptMs = (attempts: number) =>
  Math.min(5000 * 2 ** Math.min(attempts, 20), 15 * 60 * 1000);

/** What the relay needs of `@marketing-os/db/meta-forwarder`. */
export interface ForwarderDeliveries {
  claimDue(
    spoke: string,
    now: Date,
    leaseUntil: Date,
    limit: number,
  ): Promise<{ id: string; attempts: number; event: ForwardedEvent }[]>;
  markDone(id: string, now: Date): Promise<void>;
  releaseOtherSpokes(spokes: readonly string[]): Promise<number>;
  tryAgain(id: string, at: Date, error: string | null, tried: boolean): Promise<void>;
  giveUp(leadsBefore: Date, removalsBefore: Date): Promise<number>;
  deleteOld(doneBefore: Date, failedBefore: Date): Promise<number>;
}

/** The hub: passes on what is due. A spoke that is down holds up nobody else. */
export function createForwarderRelay(options: {
  store: ForwarderDeliveries;
  spokes: readonly ForwarderSpoke[];
  logger: Logger;
  errorReporter: ErrorReporter;
  fetch?: ForwarderFetch;
  now?: () => Date;
}): ForwarderTimer {
  const { store, spokes } = options;
  const now = options.now ?? (() => new Date());
  const fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const logger = options.logger.child({ component: 'forwarder' });
  const ago = (ms: number) => new Date(now().getTime() - ms);
  const later = (ms: number) => new Date(now().getTime() + ms);

  async function deliverTo({ name, url, key }: ForwarderSpoke): Promise<void> {
    const due = await store.claimDue(name, now(), later(LEASE_MS), BATCH);
    let down: string | null = null;
    for (const { id, attempts, event } of due) {
      const wait = later(nextAttemptMs(attempts));
      if (down !== null) {
        await store.tryAgain(id, wait, down, false);
        continue;
      }
      try {
        const at = { spoke: name, route: FORWARDER_ROUTES.events };
        const { status } = await call(fetch, url, key, at, event, forwardedResultSchema, 10_000);
        if (status === 'done') await store.markDone(id, now());
        else await store.tryAgain(id, wait, null, true);
      } catch (error) {
        if (!(error instanceof CallFailed)) throw error;
        logger.warn({ spoke: name, deliveryId: id, attempts, code: error.code }, 'not delivered');
        await store.tryAgain(id, wait, error.code, true);
        // Another event would fare no better, unless it is this one the spoke cannot take.
        if (error.code !== 'http_400') down = error.code;
      }
    }
  }

  /** Once per start: the list changes with a deployment only, and an older worker may still be running then. */
  let tidied = false;

  return every(2000, async () => {
    try {
      if (!tidied) {
        const freed = await store.releaseOtherSpokes(spokes.map(({ name }) => name));
        tidied = true;
        if (freed > 0) logger.warn({ pages: freed }, 'pages of removed deployments are free again');
      }
      const failed = await store.giveUp(ago(LEAD_GIVE_UP_MS), ago(REMOVAL_GIVE_UP_MS));
      if (failed > 0) {
        logger.error({ failed }, 'events given up: see pnpm forwarder:failed');
        options.errorReporter.captureException(
          new Error('Forwarder: events could not be delivered'),
          { tags: { component: 'forwarder' } },
        );
      }
      await store.deleteOld(ago(DONE_KEPT_MS), ago(FAILED_KEPT_MS));
    } catch (error) {
      logger.warn({ err: error }, 'the forwarder cannot read its deliveries');
      return;
    }
    const passes = await Promise.allSettled(spokes.map(deliverTo));
    for (const pass of passes) {
      if (pass.status === 'rejected')
        logger.warn({ err: pass.reason as unknown }, 'forwarding broke off');
    }
  });
}
