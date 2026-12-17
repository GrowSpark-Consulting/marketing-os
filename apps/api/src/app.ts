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
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { ErrorReporter } from '@marketing-os/core';
import { requestContext } from './middleware/context.js';
import { createErrorHandler, notFoundHandler } from './middleware/errors.js';
import { requestLogger } from './middleware/request-logger.js';
import { invitationsRouter } from './routes/accept-invitation.js';
import { businessesRouter } from './routes/business-routes.js';
import type { AccountDependencies, RouteDependencies } from './routes/deps.js';
import { healthRouter, type ReadinessDependencies } from './routes/health.js';
import { meRouter } from './routes/me.js';

export const JSON_BODY_LIMIT = '1mb';

export interface AppDependencies {
  config: Pick<Config, 'corsOrigins'>;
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
}

export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  // TODO(day 7): set 'trust proxy' for Render's load balancer together with rate limiting.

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
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  const v1 = express.Router();
  v1.use(healthRouter({ readiness: deps.readiness }));
  if (deps.accounts !== undefined) {
    const routeDeps: RouteDependencies = {
      ...deps.accounts,
      database: deps.database,
      logger: deps.logger,
      now: deps.accounts.now ?? (() => new Date()),
    };
    v1.use('/me', meRouter(routeDeps));
    v1.use('/businesses', businessesRouter(routeDeps));
    v1.use('/invitations', invitationsRouter(routeDeps));
  }
  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.errorReporter));

  return app;
}
