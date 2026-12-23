/**
 * Optional Sentry error reporting (Week 1 plan, day 1). Enabled only when SENTRY_DSN is set;
 * otherwise every call is a no-op. Creating the Sentry project is a TODO (docs/week-1-summary.md).
 *
 * Privacy (CLAUDE.md rule 9): Sentry v11 collects headers, cookies, bodies and user data by
 * default. We switch every category off (`ExhaustiveDataCollection` makes the build fail when an
 * SDK update adds a new one) and scrub each event again in `beforeSend`.
 *
 * Only unexpected errors (500 INTERNAL) are reported, tagged with the request ID. Sentry is
 * initialised in-process (no `--import` instrument file), so automatic instrumentation is not used;
 * errors are captured explicitly.
 *
 * Sampling (cost guard, 23 Dec 2026; docs/ops/cost-and-limits.md): every error is sent
 * (`sampleRate` 1.0, never lowered: a dropped error is a bug we never hear about). Only performance
 * tracing is sampled: SENTRY_TRACES_SAMPLE_RATE (0 to 1) when set, else 0.1 on staging and
 * production and 0 locally and in CI. Noisy loops are left to Sentry's grouping and rate limits.
 */
import { redactSecrets, scrubSecretValues } from './logger.js';
import * as Sentry from '@sentry/node';
import type { Event, ExhaustiveDataCollection, NodeOptions } from '@sentry/node';

export interface ErrorReporter {
  readonly enabled: boolean;
  /**
   * Reports an unexpected error. `tags` hold IDs only (job ID, job name, business ID), never
   * values, prompts or customer data.
   */
  captureException(error: unknown, context: ErrorContext): void;
  /** Sends queued events; call during shutdown. */
  close(timeoutMs?: number): Promise<void>;
}

export interface ErrorContext {
  requestId?: string;
  tags?: Readonly<Record<string, string>>;
}

export const noopErrorReporter: ErrorReporter = {
  enabled: false,
  captureException: () => undefined,
  close: () => Promise.resolve(),
};

export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection;

function redactRecord<T>(value: T): T {
  return redactSecrets(value as Record<string, unknown>) as T;
}

/**
 * Second layer: removes request data and user details, redacts secret-looking keys, and scrubs
 * token-shaped text (scrubSecretValues, D13) from error messages, the event message, breadcrumbs
 * and the URL, so a provider error that quotes a token never reaches Sentry.
 */
export function scrubEvent<T extends Event>(event: T): T {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    if (event.request.headers) event.request.headers = redactRecord(event.request.headers);
    if (event.request.url !== undefined) event.request.url = scrubSecretValues(event.request.url);
  }
  if (event.message !== undefined) event.message = scrubSecretValues(event.message);
  if (event.logentry) {
    if (event.logentry.message !== undefined) {
      event.logentry.message = scrubSecretValues(event.logentry.message);
    }
    if (event.logentry.params) event.logentry.params = redactRecord(event.logentry.params);
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value !== undefined) exception.value = scrubSecretValues(exception.value);
  }
  if (event.user) {
    event.user = event.user.id === undefined ? {} : { id: event.user.id };
  }
  if (event.extra) event.extra = redactRecord(event.extra);
  if (event.contexts) event.contexts = redactRecord(event.contexts);
  if (event.tags) event.tags = redactRecord(event.tags);
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((crumb) => ({
      ...crumb,
      ...(crumb.message === undefined ? {} : { message: scrubSecretValues(crumb.message) }),
      ...(crumb.data ? { data: redactRecord(crumb.data) } : {}),
    }));
  }
  return event;
}

/** Errors: always all of them. */
export const SENTRY_ERROR_SAMPLE_RATE = 1.0;

/** Default share of traces sent, by APP_ENV, when SENTRY_TRACES_SAMPLE_RATE is not set. */
export const SENTRY_DEFAULT_TRACES_SAMPLE_RATES: Readonly<Record<string, number>> = Object.freeze({
  local: 0,
  staging: 0.1,
  production: 0.1,
});

/**
 * The traces sample rate for this environment: SENTRY_TRACES_SAMPLE_RATE when it is a number from
 * 0 to 1, else the default above (0 for an unknown environment).
 */
export function tracesSampleRateFor(
  environment: string,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env['SENTRY_TRACES_SAMPLE_RATE'];
  if (raw !== undefined && raw.trim() !== '') {
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0 && value <= 1) return value;
  }
  return SENTRY_DEFAULT_TRACES_SAMPLE_RATES[environment] ?? 0;
}

export interface SentryOptions {
  dsn: string | undefined;
  environment: string;
  /** Default: tracesSampleRateFor(environment). */
  tracesSampleRate?: number;
  /** Tests pass a recording transport. */
  transport?: NodeOptions['transport'];
}

export function initSentry(options: SentryOptions): ErrorReporter {
  if (options.dsn === undefined) return noopErrorReporter;

  Sentry.init({
    dsn: options.dsn,
    environment: options.environment,
    sampleRate: SENTRY_ERROR_SAMPLE_RATE,
    tracesSampleRate: options.tracesSampleRate ?? tracesSampleRateFor(options.environment),
    dataCollection: SENTRY_DATA_COLLECTION,
    beforeSend: (event) => scrubEvent(event),
    ...(options.transport ? { transport: options.transport } : {}),
  });

  return {
    enabled: true,
    captureException(error, context) {
      const tags = {
        ...context.tags,
        ...(context.requestId === undefined ? {} : { requestId: context.requestId }),
      };
      Sentry.captureException(error, {
        ...(Object.keys(tags).length === 0 ? {} : { tags }),
      });
    },
    async close(timeoutMs = 2000) {
      await Sentry.close(timeoutMs);
    },
  };
}
