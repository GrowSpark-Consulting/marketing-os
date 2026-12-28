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
import { FORWARDER_PATH } from '@marketing-os/gateway';
import { createUnavailableStorage } from '@marketing-os/storage';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { ErrorReporter } from '@marketing-os/core';
import { GENERAL_RATE_LIMITS, ipRateLimit } from './auth/rate-limit.js';
import { requestContext } from './middleware/context.js';
import { createErrorHandler, notFoundHandler } from './middleware/errors.js';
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
  app.use(
    cors({
      origin: [...deps.config.corsOrigins],
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', IDEMPOTENCY_KEY_HEADER, REQUEST_ID_HEADER],
      exposedHeaders: [REQUEST_ID_HEADER, IDEMPOTENT_REPLAYED_HEADER],
      maxAge: 600,
    }),
  );
  // Meta's lead webhook (day 16): its signature is over the exact bytes, so that one path keeps the
  // raw body (a Buffer); the JSON parser below then leaves it alone.
  app.use(META_WEBHOOK_PATH, express.raw({ type: () => true, limit: META_WEBHOOK_BODY_LIMIT }));
  // The same for our own deployments' signed calls (day 22), only with the forwarder on.
  if (deps.accounts?.forwarder !== undefined) {
    app.use(FORWARDER_PATH, express.raw({ type: () => true, limit: FORWARDER_BODY_LIMIT }));
  }
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  const v1 = express.Router();
  // API responses are per user and often private: never stored by browsers or shared caches.
  v1.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Health and readiness first: Render polls them, so they are not rate-limited.
  v1.use(healthRouter({ readiness: deps.readiness }));
  if (deps.accounts !== undefined) {
    const routeDeps: RouteDependencies = {
      ...deps.accounts,
      database: deps.database,
      logger: deps.logger,
      storage: deps.accounts.storage ?? createUnavailableStorage(),
      now: deps.accounts.now ?? (() => new Date()),
      generalRateLimits: deps.accounts.generalRateLimits ?? GENERAL_RATE_LIMITS,
    };
    // General limit by IP before anything else (CLAUDE.md rule 14); by user after sign-in (signedIn).
    // The exemptions: calls with a valid signature, Meta's webhook (day 17) and the forwarder's (day 22).
    const ipLimit = ipRateLimit(routeDeps.rateLimits, routeDeps.generalRateLimits);
    v1.use(webhookIpLimit(routeDeps.metaWebhook, forwarderIpLimit(routeDeps.forwarder, ipLimit)));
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
  }
  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.errorReporter));

  return app;
}
