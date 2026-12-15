/**
 * Builds the Express 5 app. Dependencies are passed in so tests can replace the database and
 * Redis checks without starting the services.
 */
import { REQUEST_ID_HEADER } from '@marketing-os/contracts';
import type { Config, Logger } from '@marketing-os/core';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { ErrorReporter } from './infra/sentry.js';
import { createErrorHandler, notFoundHandler } from './middleware/errors.js';
import { requestLogger } from './middleware/request-logger.js';
import { healthRouter, type ReadinessDependencies } from './routes/health.js';

export const JSON_BODY_LIMIT = '1mb';

export interface AppDependencies {
  config: Pick<Config, 'corsOrigins'>;
  logger: Logger;
  readiness: ReadinessDependencies;
  /** Sentry reporter; omitted in tests and when SENTRY_DSN is not set. */
  errorReporter?: ErrorReporter;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  // TODO(day 7): set 'trust proxy' for Render's load balancer together with rate limiting.

  // First, so every response (including errors and CORS preflights) has X-Request-Id.
  app.use(requestLogger(deps.logger));
  app.use(helmet());
  app.use(
    cors({
      origin: [...deps.config.corsOrigins],
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', REQUEST_ID_HEADER],
      exposedHeaders: [REQUEST_ID_HEADER],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  const v1 = express.Router();
  v1.use(healthRouter({ readiness: deps.readiness }));
  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.errorReporter));

  return app;
}
