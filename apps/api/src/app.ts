/**
 * Builds the Express 5 app. Dependencies are passed in so tests can replace the database and
 * Redis checks without starting the services.
 */
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  REQUEST_ID_HEADER,
} from '@marketing-os/contracts';
import type { Config, Logger, TenantDatabase } from '@marketing-os/core';
import { FORM_LIMITS } from '@marketing-os/contracts';
import { FORWARDER_PATH } from '@marketing-os/gateway';
import { createUnavailableStorage } from '@marketing-os/storage';
import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';
import type { ErrorReporter } from '@marketing-os/core';
import { GENERAL_RATE_LIMITS, ipRateLimit } from './auth/rate-limit.js';
import { requestContext } from './middleware/context.js';
import { createErrorHandler, notFoundHandler } from './middleware/errors.js';
import { PUBLIC_FORMS_PATH, publicFormsRouter } from './modules/website/public-forms.js';
import { requestLogger } from './middleware/request-logger.js';
import { invitationsRouter } from './routes/accept-invitation.js';
import { businessesRouter } from './routes/business-routes.js';
import { docsRouter } from './routes/docs.js';
import type { AccountDependencies, RouteDependencies } from './routes/deps.js';
import { healthRouter, type ReadinessDependencies } from './routes/health.js';
import { meRouter } from './routes/me.js';
import { FORWARDER_BODY_LIMIT, forwarderIpLimit, forwarderRouter } from './routes/forwarder.js';
import { metaCallbacksRouter } from './routes/meta-callbacks.js';
import {
  META_WEBHOOK_BODY_LIMIT,
  META_WEBHOOK_PATH,
  metaWebhookRouter,
  webhookIpLimit,
} from './routes/meta-webhook.js';

export const JSON_BODY_LIMIT = '1mb';
const API_BASE = '/api/v1';
const pathInV1 = (path: string) => path.slice(API_BASE.length);

/** The body as bytes. One that cannot be read (too large, broken) counts against the caller's IP. */
function rawBody(limit: string, ipLimit: RequestHandler): RequestHandler {
  const read: RequestHandler = express.raw({ type: () => true, limit });
  return (req, res, next) => {
    read(req, res, (error?: unknown) => {
      if (error === undefined) {
        next();
        return;
      }
      Promise.resolve(
        ipLimit(req, res, () => {
          next(error);
        }),
      ).catch(next);
    });
  };
}

export interface AppDependencies {
  config: Pick<Config, 'corsOrigins'> & Partial<Pick<Config, 'trustProxyHops'>>;
  logger: Logger;
  readiness: ReadinessDependencies;
  /** Hands out tenant-scoped clients for the request context (`getContext().db`). */
  database: TenantDatabase;
  /** Sentry reporter; omitted in tests and when SENTRY_DSN is not set. */
  errorReporter?: ErrorReporter;
  /**
   * Sign-in, businesses, members and invitations (day 3). server.ts always passes them; tests of
   * health and middleware may leave them out, and then those routes are not mounted.
   */
  accounts?: AccountDependencies;
  /** Serve /api/v1/openapi.json and /api/v1/docs (local and staging; not production). */
  apiDocs?: boolean;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  // Behind Render's load balancer (day 7): trust exactly TRUST_PROXY_HOPS proxies, so req.ip is the
  // address our own proxy saw, never a value the client put first in X-Forwarded-For. 0 (local, and
  // the default) trusts nothing: req.ip is the socket address.
  const trustProxyHops = deps.config.trustProxyHops ?? 0;
  if (trustProxyHops > 0) app.set('trust proxy', trustProxyHops);

  // First, so every response (including errors and CORS preflights) has X-Request-Id.
  app.use(requestLogger(deps.logger));
  // Everything after this runs inside the request context (request ID, later user and business).
  app.use(requestContext(deps.database));
  app.use(helmet());
  // The public form endpoint of customers' websites (day 27) answers CORS itself: only the live domains of that site.
  const appCors = cors({
    origin: [...deps.config.corsOrigins],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', IDEMPOTENCY_KEY_HEADER, REQUEST_ID_HEADER],
    exposedHeaders: [REQUEST_ID_HEADER, IDEMPOTENT_REPLAYED_HEADER],
    maxAge: 600,
  });
  app.use((req, res, next) => {
    if (req.path.startsWith(`${PUBLIC_FORMS_PATH}/`)) {
      next();
      return;
    }
    appCors(req, res, next);
  });
  const v1 = express.Router();
  // API responses are per user and often private: never stored by browsers or shared caches.
  v1.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Health and readiness first: Render polls them, so they are not rate-limited.
  v1.use(healthRouter({ readiness: deps.readiness }));
  const routeDeps: RouteDependencies | undefined =
    deps.accounts === undefined
      ? undefined
      : {
          ...deps.accounts,
          database: deps.database,
          logger: deps.logger,
          storage: deps.accounts.storage ?? createUnavailableStorage(),
          now: deps.accounts.now ?? (() => new Date()),
          generalRateLimits: deps.accounts.generalRateLimits ?? GENERAL_RATE_LIMITS,
        };
  if (routeDeps !== undefined) {
    // General limit by IP before anything else (CLAUDE.md rule 14); by user after sign-in (signedIn). It runs
    // before a body is read, so a caller who sends broken or huge bodies is limited like any other.
    const ipLimit = ipRateLimit(routeDeps.rateLimits, routeDeps.generalRateLimits);
    // The exemptions: calls with a valid signature, Meta's webhook (day 17) and the forwarder's (day 22). A
    // signature is over the exact bytes, so these two paths keep the raw body (a Buffer) and are read first;
    // the JSON parser below then leaves it alone.
    v1.use(pathInV1(META_WEBHOOK_PATH), rawBody(META_WEBHOOK_BODY_LIMIT, ipLimit));
    if (routeDeps.forwarder !== undefined) {
      v1.use(pathInV1(FORWARDER_PATH), rawBody(FORWARDER_BODY_LIMIT, ipLimit));
    }
    v1.use(webhookIpLimit(routeDeps.metaWebhook, forwarderIpLimit(routeDeps.forwarder, ipLimit)));
  }
  // A visitor's form: at most 64 KB (review F10), before the general parser.
  v1.use(pathInV1(PUBLIC_FORMS_PATH), express.json({ limit: FORM_LIMITS.bodyBytes }));
  v1.use(express.json({ limit: JSON_BODY_LIMIT }));
  if (routeDeps !== undefined) {
    if (deps.apiDocs === true) v1.use(docsRouter());
    v1.use('/me', meRouter(routeDeps));
    v1.use('/businesses', businessesRouter(routeDeps));
    v1.use('/invitations', invitationsRouter(routeDeps));
    // Meta's callbacks and the public deletion status (day 13): no sign-in, signed by Meta.
    v1.use('/connections/meta', metaCallbacksRouter(routeDeps));
    // Meta's lead webhook (day 16): no sign-in, signed by Meta (X-Hub-Signature-256).
    v1.use('/webhooks/meta', metaWebhookRouter(routeDeps));
    // The forwarder of a shared Meta app (day 22): no sign-in, signed by our other deployment.
    v1.use('/forwarder', forwarderRouter(routeDeps));
    // Forms on customers' websites (day 27): no sign-in, the business from the page's Origin.
    v1.use(
      pathInV1(PUBLIC_FORMS_PATH),
      publicFormsRouter({
        database: routeDeps.database,
        siteHosts: routeDeps.siteHosts,
        rateLimits: routeDeps.rateLimits,
        tokenKey: routeDeps.publicForms?.tokenKey ?? null,
        ...(routeDeps.publicForms?.limits === undefined
          ? {}
          : { limits: routeDeps.publicForms.limits }),
        now: routeDeps.now,
      }),
    );
  }
  app.use(API_BASE, v1);

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.errorReporter));

  return app;
}
