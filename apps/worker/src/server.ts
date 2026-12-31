/**
 * Worker entry point (Week 1 plan day 5): runs BullMQ jobs, the outbox relay and the hourly
 * maintenance (day 11: expired idempotency records).
 * Run with `pnpm dev` (starts the API and the worker) or `pnpm --filter @marketing-os/worker start`.
 *
 * Same config as the API (packages/core, config.ts): it refuses to start on a missing or invalid
 * value, and outside a local machine without a real email sender.
 */
import {
  AiProviderConfigError,
  createAi,
  createAiProvider,
  type AiProvider,
} from '@marketing-os/ai';
import {
  ConfigError,
  createEmailSender,
  createLogger,
  findContext,
  initSentry,
  loadConfig,
  type Config,
} from '@marketing-os/core';
import { createSafeFetcher } from '@marketing-os/core/fetch';
import { createStorageFromEnv } from '@marketing-os/storage';
import { createDatabase } from '@marketing-os/db';
import {
  connectRedisMetaLimiter,
  createMetaClientFromEnv,
  MetaConfigError,
  type MetaClient,
} from '@marketing-os/connector-meta';
import {
  aiEventRecorder,
  createForwarderHub,
  createForwarderPageSync,
  createForwarderRelay,
  createMetaConnections,
  createMetaLeads,
  vaultChangeRecorder,
} from '@marketing-os/gateway';
import { createVault } from '@marketing-os/vault';
import { createBusinessErasureStore, createMaintenanceStore } from '@marketing-os/db/maintenance';
import { createMetaCallbackStore } from '@marketing-os/db/meta-callbacks';
import { createMetaForwarderStore } from '@marketing-os/db/meta-forwarder';
import { resumeOverdueDeletions } from './jobs/business-deletion/overdue.js';
import { createOutboxRelayStore } from '@marketing-os/db/outbox-relay';
import { createTaskRecoveryStore } from '@marketing-os/db/task-recovery';
import {
  createOutboxRelay,
  createQueues,
  enqueueToQueues,
  startWorkers,
  type JobRuntime,
} from '@marketing-os/queue';
import { createBacklogWatch } from './backlog-watch.js';
import { jobDefinitions } from './jobs.js';
import { leadReplySenders } from './lead-reply-senders.js';
import { createMaintenance } from './maintenance.js';
import { recoverLostTasks } from './task-recovery.js';

const SHUTDOWN_TIMEOUT_MS = 30_000;

function readConfig(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const config = readConfig();
const logger = createLogger({
  level: config.logLevel,
  base: { service: 'worker', env: config.appEnv },
});
const errorReporter = initSentry({ dsn: config.sentryDsn, environment: config.appEnv });
const database = createDatabase({ connectionString: config.databaseUrl });
const runtime: JobRuntime = { database, logger, errorReporter };

function readAiProvider(): AiProvider {
  try {
    return createAiProvider(config.appEnv);
  } catch (error) {
    if (error instanceof AiProviderConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const queues = createQueues({ redisUrl: config.redisUrl });
const aiProvider = readAiProvider();
const ai = createAi({
  database,
  provider: aiProvider,
  logger,
  errorReporter,
  // OpenAI refused our account: stop taking AI jobs until `pnpm ai:resume` (they wait, not fail).
  onPause: () => queues.get('ai').pause(),
  // Day 6: 80% / 100% of the allowance and AI paused: activity log and Owners'/Admins' notifications.
  events: aiEventRecorder(database),
});

// The vault (D13) and Connect with Facebook (day 13): the Meta jobs read the token at the moment
// of a call. Every vault change is logged and Owners get an email alert, as in the API.
const vault = createVault({
  keyring: config.vaultKeyring,
  database,
  onChange: vaultChangeRecorder(),
});
// Day 15: one request line per ad account, shared with the API through Redis (D23).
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
// One Meta app for several deployments (day 22, D23): a hub passes Meta's events on, a spoke tells the hub
// which Pages it has. The work has no business, so it runs on a timer like the outbox relay.
const { forwarder } = config;
const hub = forwarder.mode === 'spoke' ? createForwarderHub(forwarder) : undefined;
const forwarderStore = createMetaForwarderStore(database);
const forwarderTimer =
  forwarder.mode === 'hub'
    ? createForwarderRelay({
        store: forwarderStore,
        spokes: forwarder.spokes,
        logger,
        errorReporter,
      })
    : hub === undefined
      ? undefined
      : createForwarderPageSync({ store: forwarderStore, hub, logger });
const metaConnections = createMetaConnections({
  vault,
  meta: metaClient,
  database,
  ...(hub === undefined ? {} : { hub }),
});
// Day 16: leads from Meta instant forms (the lead job, the 15-minute safety net, the clean-up).
const metaLeads = createMetaLeads({ vault, meta: metaClient });

const fetcher = createSafeFetcher();
const maintenanceStore = createMaintenanceStore(database);
const businessErasure = createBusinessErasureStore(database);
const definitions = jobDefinitions({
  email: createEmailSender({
    provider: config.emailProvider,
    logger,
    appEnv: config.appEnv,
    ...(config.resend === undefined ? {} : { resend: config.resend }),
  }),
  webAppUrl: config.webAppUrl,
  ai,
  brainMemory: database.brainMemory,
  platform: database.platform,
  metricsRollup: database.metricsRollup,
  // The safe website reader (day 9): public addresses only, limits per page (packages/core/fetch).
  fetcher,
  // Object storage (D20): brochures and media; every call is 503 when STORAGE_ENDPOINT is empty.
  storage: createStorageFromEnv(logger),
  // Day 11: the contact erase job ("delete my data").
  maintenance: maintenanceStore,
  businessErasure,
  vault,
  metaConnections,
  metaCallbacks: createMetaCallbackStore(database),
  metaLeads,
  leadReplySenders,
  metaPublishEnabled: config.metaPublishEnabled,
});
const workers = startWorkers({ redisUrl: config.redisUrl, definitions, runtime });
const outboxStore = createOutboxRelayStore(database);
const relay = createOutboxRelay({
  store: outboxStore,
  enqueue: enqueueToQueues(queues),
  logger,
  errorReporter,
});
relay.start();
const taskRecovery = createTaskRecoveryStore(database);
// Day 11: hourly clean-up of expired idempotency records (stored responses may hold contact details).
const maintenance = createMaintenance({
  store: maintenanceStore,
  logger,
  // Week 5 (D36): deletions of a business that an outage stopped.
  resumeDeletions: (now) =>
    resumeOverdueDeletions({ store: businessErasure, database, logger, now }),
  // D49: scheduled tasks whose job Redis lost.
  recoverTasks: () => recoverLostTasks({ store: taskRecovery, queues, database }),
});
maintenance.start();
// Week 10: tells us when work does not get through (docs/ops/monitoring.md).
const backlogWatch = createBacklogWatch({ outbox: outboxStore, queues, logger, errorReporter });
backlogWatch.start();
forwarderTimer?.start();
logger.info(
  {
    queues: workers.queues,
    jobs: definitions.map((d) => d.type.name),
    aiProvider: aiProvider.name,
    sentry: errorReporter.enabled,
  },
  'worker started',
);

let shuttingDown: Promise<void> | undefined;
function shutdown(reason: string, exitCode: number): Promise<void> {
  shuttingDown ??= (async () => {
    logger.info({ reason }, 'worker shutting down');
    const force = setTimeout(() => {
      logger.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'worker shutdown timed out');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    // Stop taking work first, let running jobs finish, then close the clients.
    await relay.stop();
    await Promise.all([maintenance.stop(), backlogWatch.stop(), forwarderTimer?.stop()]);
    await workers.close();
    const results = await Promise.allSettled([
      queues.close(),
      metaLimiter.close(),
      fetcher.close(),
      database.close(),
      errorReporter.close(),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') logger.warn({ err: result.reason }, 'error while closing');
    }
    clearTimeout(force);
    logger.info('worker shutdown complete');
    process.exit(exitCode);
  })();
  return shuttingDown;
}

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
