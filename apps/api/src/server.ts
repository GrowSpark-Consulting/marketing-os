/**
 * API entry point: validate config, connect probes, listen, shut down gracefully.
 * Run with `pnpm dev` (repo root) or `pnpm --filter @marketing-os/api start` after a build.
 */
import { AiProviderConfigError, createAi, createAiProvider } from '@marketing-os/ai';
import {
  connectRedisMetaLimiter,
  createMetaClientFromEnv,
  MetaConfigError,
  readMetaWebhookVerifyToken,
  type MetaClient,
} from '@marketing-os/connector-meta';
import {
  ConfigError,
  createClerkSignIn,
  createLogger,
  findContext,
  loadConfig,
  type Config,
} from '@marketing-os/core';
import { createSafeFetcher } from '@marketing-os/core/fetch';
import { createDatabase, createDatabaseProbe } from '@marketing-os/db';
import { createMetaCallbackStore } from '@marketing-os/db/meta-callbacks';
import { createMetaForwarderStore } from '@marketing-os/db/meta-forwarder';
import { createMetaWebhookStore } from '@marketing-os/db/meta-webhooks';
import { createSiteHostStore } from '@marketing-os/db/site-hosts';
import { SUPPORT_EMAIL_SETTING } from '@marketing-os/contracts';
import {
  aiEventRecorder,
  createApprovals,
  createGateway,
  createCampaignDrafts,
  createLeadForms,
  createForwarderHub,
  createMetaConnections,
  createMetaLeads,
  createNotifications,
  vaultChangeRecorder,
} from '@marketing-os/gateway';
import { createQueues } from '@marketing-os/queue';
import { createSitesPublishedStorageFromEnv, createStorageFromEnv } from '@marketing-os/storage';
import { createDomainChecks, createVercelDomainsFromEnv } from '@marketing-os/connector-vercel';
import { createVault } from '@marketing-os/vault';
import { createApp } from './app.js';
import { createRateLimitStoreFor } from './infra/rate-limit-store.js';
import { createRedisProbe } from './infra/redis.js';
import { initSentry } from '@marketing-os/core';
import { FormTokenConfigError, formTokenKeyFromEnv } from './modules/website/public-forms.js';
import { websiteLockHook } from './modules/website/lock-hook.js';
import { createWebsiteModule } from './modules/website/publishing.js';
import { apiActionRegistry } from './services/actions.js';
import { createShutdown } from './shutdown.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

function readConfig(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      // The logger needs config, so report config problems on stderr and refuse to start.
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const config = readConfig();
const logger = createLogger({
  level: config.logLevel,
  base: { service: 'api', env: config.appEnv },
});
const errorReporter = initSentry({ dsn: config.sentryDsn, environment: config.appEnv });

const database = createDatabase({ connectionString: config.databaseUrl });
const databaseProbe = createDatabaseProbe(config.databaseUrl);
const redis = createRedisProbe(config.redisUrl, logger);
const rateLimits = createRateLimitStoreFor(config.redisUrl, logger);
const queues = createQueues({ redisUrl: config.redisUrl });

// The AI layer (usage, estimates, admission of AI work). The API never calls the provider itself:
// AI work runs in the worker. Outside local, a missing OPENAI_API_KEY already stopped loadConfig.
let aiProvider;
try {
  aiProvider = createAiProvider(config.appEnv);
} catch (error) {
  if (error instanceof AiProviderConfigError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  throw error;
}
const ai = createAi({
  database,
  provider: aiProvider,
  logger,
  errorReporter,
  rateLimits,
  // Day 6: 80% / 100% of the allowance and AI paused: activity log and Owners'/Admins' notifications.
  events: aiEventRecorder(database),
});

// The vault (D13). Day 6: every change is logged and Owners get an email alert (gateway events).
const vault = createVault({
  keyring: config.vaultKeyring,
  database,
  onChange: vaultChangeRecorder(),
});

// Connect with Facebook (day 13, D23): our Meta app from platform config; without it the Meta
// routes answer 503 meta_not_configured. Half-set Meta settings stop the start.
// Day 15: one request line per ad account, shared with the worker through Redis (D23).
const metaLimiter = connectRedisMetaLimiter(config.redisUrl, (err) => {
  logger.warn({ err }, 'meta limiter redis error: per-process limits meanwhile');
});
function readMetaClient(): MetaClient | null {
  try {
    return createMetaClientFromEnv(process.env, config.webAppUrl, {
      limiter: metaLimiter,
      businessKey: () => findContext()?.businessId,
    });
  } catch (error) {
    if (error instanceof MetaConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}
const metaClient = readMetaClient();
// One Meta app for several deployments (day 22, D23): off, the hub, or a spoke that asks the hub.
const forwarderStore = createMetaForwarderStore(database);
const { forwarder } = config;
const hub = forwarder.mode === 'spoke' ? { hub: createForwarderHub(forwarder) } : {};
const metaConnections = createMetaConnections({ vault, meta: metaClient, database, ...hub });
// Lead forms, leads and Meta's lead webhook (day 16). The Page → business read and the one-business-
// per-Page claim are the narrow store `@marketing-os/db/meta-webhooks` (approved exception, D23).
const metaWebhookStore = createMetaWebhookStore(database, {
  forwarderHub: forwarder.mode === 'hub',
});
const metaLeadForms = createLeadForms({
  vault,
  meta: metaClient,
  claims: metaWebhookStore,
  ...hub,
});
const metaLeads = createMetaLeads({ vault, meta: metaClient });
// The campaign wizard's drafts and targeting search (day 17, D26): reads on Meta only.
// Day 18: the checklist opens the landing page a person typed, only through the safe fetcher (day 9).
const fetcher = createSafeFetcher();
const campaignDrafts = createCampaignDrafts({ connections: metaConnections, pages: fetcher });
// Developer B's website (Week 4 days 24 and 26): published-site storage, Vercel for customers' domains, and the checks
// that a domain reaches our renderer, through the same safe fetcher.
const sitesPublished = createSitesPublishedStorageFromEnv();
const domainChecks = createDomainChecks({ fetcher });
// The public form endpoint's start tokens (day 27): FORMS_TOKEN_SECRET, platform config. A short one stops the start.
function readFormTokenKey(): Buffer | null {
  try {
    return formTokenKeyFromEnv(process.env, config.appEnv, (message) => {
      logger.warn(message);
    });
  } catch (error) {
    if (error instanceof FormTokenConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}
const publicForms = { tokenKey: readFormTokenKey() };
const websiteDomains = {
  vercel: createVercelDomainsFromEnv(),
  checks: domainChecks,
  sites: sitesPublished,
};

// The action gateway (day 6): every important action, then the Approvals inbox and notifications.
const actions = apiActionRegistry({
  ai,
  queues,
  campaignDrafts,
  platform: database.platform,
  // Developer B's website module (D33; Week 4 day 24): the facts of a publish. The worker's job builds it.
  website: createWebsiteModule({ sites: sitesPublished, checks: domainChecks }),
  // Developer B's modules add theirs here (docs/api/business-deletion.md).
  lockHooks: [websiteLockHook],
  now: () => new Date(),
});
const gateway = createGateway({ platform: database.platform, actions });
const approvals = createApprovals({ database, platform: database.platform, actions });
const notifications = createNotifications();

function readVerifyToken(): string | null {
  try {
    return readMetaWebhookVerifyToken(process.env);
  } catch (error) {
    if (error instanceof MetaConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}
const metaWebhook =
  metaClient === null
    ? undefined
    : {
        store: metaWebhookStore,
        appSecret: metaClient.config.appSecret,
        verifyToken: readVerifyToken(),
      };
// Meta's deauthorise and data-deletion callbacks (day 13): only with our Meta app's secret.
const metaCallbacks =
  metaClient === null
    ? undefined
    : {
        store: createMetaCallbackStore(database),
        appSecret: metaClient.config.appSecret,
        webAppUrl: config.webAppUrl,
        supportEmail: async () => {
          const value = await database.platform.getSetting(SUPPORT_EMAIL_SETTING);
          return typeof value === 'string' ? value : null;
        },
      };

// Sign-in (D1). Without CLERK_SECRET_KEY (allowed only locally, see config) sign-in routes answer 503.
const signIn =
  config.clerk.secretKey === undefined
    ? undefined
    : createClerkSignIn({
        secretKey: config.clerk.secretKey,
        jwtKey: config.clerk.jwtKey,
        authorizedParties: config.corsOrigins,
      });
if (signIn === undefined) {
  logger.warn('CLERK_SECRET_KEY is not set: sign-in routes will answer 503 SERVICE_UNAVAILABLE');
}

const app = createApp({
  config,
  logger,
  errorReporter,
  readiness: { database: () => databaseProbe.check(), redis: () => redis.check() },
  database,
  // OpenAPI docs for the frontend developer on local and staging (day 7); not in production.
  apiDocs: config.appEnv !== 'production',
  accounts: {
    signIn,
    identity: database.identity,
    platform: database.platform,
    consentAudit: database.consentAudit,
    userIdempotency: database.userIdempotency,
    rateLimits,
    ai,
    queues,
    gateway,
    approvals,
    notifications,
    vault,
    metaConnections,
    ...(metaCallbacks === undefined ? {} : { metaCallbacks }),
    metaLeadForms,
    metaLeads,
    campaignDrafts,
    ...(metaWebhook === undefined ? {} : { metaWebhook }),
    ...(forwarder.mode === 'off'
      ? {}
      : {
          forwarder: {
            mode: forwarder.mode,
            store: forwarderStore,
            keys: new Map(
              forwarder.mode === 'hub'
                ? forwarder.spokes.map((spoke) => [spoke.name, spoke.key])
                : [[forwarder.name, forwarder.key]],
            ),
          },
        }),
    // Object storage (D20; day 9): 503 for file routes when STORAGE_ENDPOINT is not set.
    storage: createStorageFromEnv(logger),
    siteHosts: createSiteHostStore(database),
    websiteDomains,
    publicForms,
    metricsRollup: database.metricsRollup,
  },
});

const server = app.listen(config.apiPort, (error) => {
  if (error) {
    logger.fatal({ err: error }, 'API failed to start');
    process.exit(1);
  }
  logger.info(
    { port: config.apiPort, sentry: errorReporter.enabled },
    `API listening on http://localhost:${config.apiPort}`,
  );
});

const shutdown = createShutdown({
  server,
  closers: [
    () => database.close(),
    () => databaseProbe.close(),
    () => redis.close(),
    () => rateLimits.close(),
    () => metaLimiter.close(),
    () => queues.close(),
    () => fetcher.close(),
    () => errorReporter.close(),
  ],
  logger,
  timeoutMs: SHUTDOWN_TIMEOUT_MS,
  exit: (code) => process.exit(code),
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(signal, 0));
}
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  errorReporter.captureException(reason, {});
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'uncaught exception');
  errorReporter.captureException(error, {});
  void errorReporter.close(2000).finally(() => process.exit(1));
});
