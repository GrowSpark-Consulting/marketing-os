/**
 * Test harness for the sign-in, business, member and invitation routes: the real app on the real
 * PostgreSQL (tenant client and identity store), the test sign-in adapter (signed test tokens, never
 * Clerk), an in-memory rate-limit store, a captured email sender and an adjustable clock.
 *
 * Emails go through the outbox (day 5): the harness remembers every business the app touched and
 * `deliverEmails()` runs those businesses' pending outbox rows in-process through runJob (the same
 * checks and context as the worker), with the email job writing into `emails`.
 *
 * Every run uses its own user IDs and emails, so runs never collide. The businesses, users and files a test file created are
 * deleted when it is done (`setupFiles` in vitest.config.ts).
 */
import { randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import { Writable } from 'node:stream';
import type { BusinessResponse, Member, Role } from '@marketing-os/contracts';
import {
  createLogger,
  createTestSignIn,
  getContext,
  noopErrorReporter,
  parseVaultKeys,
  type EmailMessage,
  type TenantDatabase,
  type TestTokenClaims,
} from '@marketing-os/core';
import type { SafeFetcher } from '@marketing-os/core/fetch';
import { createDatabase, type Database } from '@marketing-os/db';
import { createMetaCallbackStore, type MetaCallbackStore } from '@marketing-os/db/meta-callbacks';
import { createMetaForwarderStore } from '@marketing-os/db/meta-forwarder';
import { createMetaWebhookStore, type MetaWebhookStore } from '@marketing-os/db/meta-webhooks';
import { createSiteHostStore } from '@marketing-os/db/site-hosts';
import { createMetaClient, type UploadTransport } from '@marketing-os/connector-meta';
import {
  fixtureFetch,
  TEST_CONFIG,
  type FixtureFetch,
  type Recorded,
} from '@marketing-os/connector-meta/testing';
import { createVault, type Vault } from '@marketing-os/vault';
import { createAi, createFakeProvider, type Ai, type FakeProvider } from '@marketing-os/ai';
import type { PublicFormLimits } from '../modules/website/public-forms.js';
import type { WebsiteDomainDependencies } from '../modules/website/domains.js';
import { createWebsiteModule } from '../modules/website/publishing.js';
import { withPrivateAiPause } from '@marketing-os/ai/testing';
import {
  approvalExpireHandler,
  createAdImages,
  createAdVideos,
  createApprovals,
  createCampaignDrafts,
  campaignChangeActions,
  createActionRegistry,
  createCampaignControl,
  createCampaignPublisher,
  createCampaignSync,
  createGateway,
  createLeadForms,
  createMetaConnections,
  createMetaLeads,
  createNotifications,
  createPublishSwitch,
  emailAlertHandler,
  leadFollowUpHandler,
  metaAdImagesSendHandler,
  metaAdVideoHandler,
  metaAssetsSyncHandler,
  metaCampaignChangeHandler,
  metaCampaignDeleteHandler,
  metaCampaignPauseHandler,
  metaCampaignSyncHandlers,
  metaCampaignPublishHandler,
  metaCampaignStartHandler,
  metaDataDeletionHandler,
  metaLeadProcessHandler,
  metaLeadsCleanupHandler,
  metaLeadsSafetyNetHandler,
  metaTokenHealthHandler,
  scheduledTaskChangeHandler,
  testBroadcastHandler,
  vaultChangeRecorder,
  type CampaignDrafts,
  type ForwarderHub,
  type LeadForms,
  type MetaConnections,
  type MetaLeads,
} from '@marketing-os/gateway';
import {
  createQueues,
  eventHandlers,
  invitationEmailHandler,
  type EventConsumer,
  type Queues,
} from '@marketing-os/queue';
import {
  createSitesPublishedStorageFromEnv,
  assertKeyInBusiness,
  createS3Storage,
  createUnavailableStorage,
  storageConfigFromEnv,
  type RangeStorage,
  type Storage,
} from '@marketing-os/storage';
import { deliverOutbox } from '@marketing-os/queue/testing';
import request from 'supertest';
import { expect } from 'vitest';
import { createApp } from '../app.js';
import { apiActionRegistry } from '../services/actions.js';
import {
  createMemoryRateLimitStore,
  RATE_LIMITS,
  type GeneralRateLimits,
  type RateLimitStore,
} from '../auth/rate-limit.js';
import type { AccountDependencies } from '../routes/deps.js';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Start Docker (pnpm infra:up) and create .env from .env.example.`,
    );
  }
  return value;
}

export interface TestUser {
  sub: string;
  email: string;
  name: string;
  /** A token signed in just now (recent login). */
  token: string;
  /** A token whose last sign-in was 30 minutes ago (fails requireRecentLogin). */
  staleToken: string;
  issue(claims?: Partial<TestTokenClaims>): string;
}

export interface Harness {
  app: ReturnType<typeof createApp>;
  database: Database;
  emails: EmailMessage[];
  run: string;
  clock: { now: Date };
  /** The AI layer of the app (fake provider). */
  ai: Ai;
  /** The fake AI provider (no network). */
  aiProvider: FakeProvider;
  /** Real BullMQ queues on the local Redis, under a prefix of this run (no worker consumes them). */
  queues: Queues;
  /** The app's object storage. */
  storage: Storage;
  /** What the app was built with (for tests that build a second app). */
  accounts: AccountDependencies;
  /** Connect with Facebook (option `meta`): recorded Meta responses, never live calls. */
  meta: MetaHarness | undefined;
  /** Log lines (option `capture`). */
  logs: string[];
  /** Errors the app reported to Sentry, with their context (option `capture`). */
  reported: { error: unknown; context: unknown }[];
  user(label: string): TestUser;
  /** Creates a business as `owner`; returns it. */
  createBusiness(owner: TestUser, name?: string): Promise<BusinessResponse>;
  /** Invites `user` with `role` (as `by`), accepts it; returns the membership. */
  addMember(businessId: string, by: TestUser, user: TestUser, role: Role): Promise<Member>;
  /**
   * Runs the pending outbox rows of every business the app has touched, in-process: emails (the
   * invitation and the alerts), the fake broadcast and approval expiry (when due on `clock`).
   * The AI test job is not run (it needs the worker's AI handler). `maxAttempts` above 1: a job that throws
   * could still be tried again, and the next delivery does.
   */
  deliverEmails(maxAttempts?: number): Promise<void>;
  /** Delivers pending emails, then returns the token from the last invitation email to `email`. */
  invitationTokenFor(email: string): Promise<string>;
  close(): Promise<void>;
}

/** The verify token of the test webhook (META_WEBHOOK_VERIFY_TOKEN). */
export const TEST_WEBHOOK_VERIFY_TOKEN = 'test-verify-token-0123456789';

export interface MetaHarness {
  vault: Vault;
  connections: MetaConnections;
  store: MetaCallbackStore;
  /** Day 16: lead forms, leads and the Page → business store. */
  leadForms: LeadForms;
  leads: MetaLeads;
  /** Day 17: the campaign wizard's drafts. */
  campaignDrafts: CampaignDrafts;
  /** Day 19: META_PUBLISH_ENABLED of this harness (default off, as everywhere), and the AI pause it sees. */
  publishing: { platformEnabled: boolean; aiPaused: boolean };
  /** How long the publish job slept, in ms (it never really does here). */
  slept: number[];
  /** Day 22: what takes a video instead of Meta's upload address. Default: nothing does. */
  video: { upload: UploadTransport };
  webhookStore: MetaWebhookStore;
  /** Every Meta request (method, URL, form body) since the last setRoutes. */
  requests(): FixtureFetch['requests'];
  /** Replaces the recorded responses (Graph path → response, see fixtureFetch). */
  setRoutes(routes: Record<string, Recorded | Recorded[]>): void;
  /** Every Meta URL requested since the last setRoutes. */
  urls(): URL[];
}

/** One user of a test file makes a business for every test; the limit itself is tested in security.integration.test.ts. */
const withoutBusinessCreateLimit = (store: RateLimitStore): RateLimitStore => ({
  hit: (key, windowMs) =>
    key.includes(RATE_LIMITS.businessCreate.name)
      ? Promise.resolve({ count: 1, resetMs: windowMs })
      : store.hit(key, windowMs),
});

export interface HarnessOptions {
  /**
   * Builds the vault (a fresh test key), the Meta client on recorded responses (no network), the
   * connection service and the callback store, and runs the Meta jobs in deliverEmails().
   */
  meta?: boolean;
  /** Keeps every log line (level trace) in `logs` and every error sent to Sentry in `reported`. */
  capture?: boolean;
  /** Default: in memory, without the limit on creating businesses: one user makes one for every test of a file. */
  rateLimits?: RateLimitStore;
  /** Another database, for a test that writes a lot (@marketing-os/db/testing). Default: DATABASE_URL. */
  connectionString?: string;
  /**
   * General limits by IP and user (day 7). Default: high enough that no test suite reaches them
   * (every request in a test comes from one IP); the rate-limit tests set small ones.
   */
  generalRateLimits?: GeneralRateLimits;
  /** Express 'trust proxy' hops (TRUST_PROXY_HOPS). Default 0. */
  trustProxyHops?: number;
  /**
   * This harness's AI layer starts paused. Every harness has its own pause flag in memory, never the
   * real, global setting (`ai.paused`), which test files running in parallel would share.
   */
  aiPaused?: boolean;
  /** What opens landing pages for the campaign checklist (day 18). Default: nothing does. */
  pages?: Pick<SafeFetcher, 'fetch'>;
  /** Who takes `lead.received` (D43). Default: nobody. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each consumer checks its events with its own schemas
  eventConsumers?: (database: Database) => readonly EventConsumer<any>[];
  /** Object storage. Default: MinIO from STORAGE_* (`pnpm infra:up`), else every call is 503. */
  storage?: Storage & RangeStorage;
  /** What downloads Meta's suggested pictures (day 22). Default: nothing does. */
  files?: Pick<SafeFetcher, 'fetch'>;
  /** Day 26: Vercel and the domain checks of the website's domains (fakes). Default: none, those routes answer 503. */
  websiteDomains?: WebsiteDomainDependencies;
  /** Day 27: the public form endpoint's limits. The token key is always a fixed test key. */
  publicFormLimits?: PublicFormLimits;
  /** Day 22: this deployment shares its Meta app. Default: off. `hub`: what a spoke asks. */
  forwarder?: {
    mode: 'hub' | 'spoke';
    keys: ReadonlyMap<string, KeyObject>;
    hub?: ForwarderHub;
  };
}

/** The test storage: the local MinIO when configured (CI configures it). */
export function testStorage(): Storage & RangeStorage {
  const config = storageConfigFromEnv(process.env);
  return config === undefined ? createUnavailableStorage() : createS3Storage({ config });
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const database = createDatabase({
    connectionString: options.connectionString ?? requireEnv('DATABASE_URL'),
  });
  const signIn = createTestSignIn();
  const emails: EmailMessage[] = [];
  const clock = { now: new Date() };
  const run = randomUUID().slice(0, 8);
  const silent = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });

  const logs: string[] = [];
  const reported: { error: unknown; context: unknown }[] = [];
  const logger =
    options.capture === true
      ? createLogger({
          level: 'trace',
          destination: new Writable({
            write(chunk: Buffer, _encoding, callback) {
              logs.push(chunk.toString('utf8'));
              callback();
            },
          }),
        })
      : createLogger({
          level: process.env.TEST_LOG === '1' ? 'error' : 'silent',
          ...(process.env.TEST_LOG === '1' ? {} : { destination: silent }),
        });
  // Every business the app opens a tenant client for; their outboxes are delivered on demand.
  const businesses = new Set<string>();
  const trackingDatabase: TenantDatabase = {
    forBusiness(businessId) {
      const client = database.forBusiness(businessId);
      businesses.add(businessId.toLowerCase());
      return client;
    },
  };
  const captureEmail = {
    send(message: EmailMessage) {
      emails.push(message);
      return Promise.resolve();
    },
  };
  let meta: MetaHarness | undefined;
  if (options.meta === true) {
    const parsed = parseVaultKeys(`v1:${randomBytes(32).toString('base64')}`, 'v1');
    if (!parsed.ok) throw new Error('bad test keyring');
    const vault = createVault({
      keyring: parsed.keyring,
      database,
      onChange: vaultChangeRecorder(),
      now: () => clock.now,
    });
    let recorded: FixtureFetch = fixtureFetch({});
    const video: MetaHarness['video'] = {
      upload: () => Promise.reject(new Error('No upload expected')),
    };
    const client = createMetaClient({
      upload: (url, input) => video.upload(url, input),
      config: { ...TEST_CONFIG, redirectUri: 'http://app.test/connections/meta/callback' },
      fetch: (input, init) => recorded.fetch(input, init),
      sleep: () => Promise.resolve(),
      maxWaitMs: 0,
    });
    const hub = options.forwarder?.hub === undefined ? {} : { hub: options.forwarder.hub };
    const connections = createMetaConnections({
      vault,
      meta: client,
      database,
      ...hub,
      now: () => clock.now,
    });
    const store = createMetaCallbackStore(database);
    const webhookStore = createMetaWebhookStore(database, {
      forwarderHub: options.forwarder?.mode === 'hub',
    });
    meta = {
      vault,
      connections,
      store,
      leadForms: createLeadForms({
        vault,
        meta: client,
        claims: webhookStore,
        ...hub,
        now: () => clock.now,
      }),
      leads: createMetaLeads({ vault, meta: client, now: () => clock.now }),
      campaignDrafts: createCampaignDrafts({
        connections,
        pages: options.pages ?? null,
        now: () => clock.now,
      }),
      publishing: { platformEnabled: false, aiPaused: false },
      slept: [],
      video,
      webhookStore,
      requests: () => recorded.requests,
      setRoutes: (routes) => {
        recorded = fixtureFetch(routes);
      },
      urls: () => recorded.urls,
    };
  }
  const storage = options.storage ?? testStorage();
  const metaJobsOf = ({ connections, campaignDrafts, publishing, slept }: MetaHarness) => {
    const images = createAdImages({
      connections,
      readFile: (key) => storage.read(assertKeyInBusiness(key, getContext().requireBusinessId())),
      now: () => clock.now,
    });
    const checks = {
      connections,
      drafts: campaignDrafts,
      switchedOn: () => createPublishSwitch(publishing)(),
      aiPaused: async () => publishing.aiPaused || (await ai.isPaused()),
      now: () => clock.now,
    };
    const control = createCampaignControl(checks);
    const sync = createCampaignSync({
      connections,
      gateway: createGateway({
        platform: database.platform,
        actions: createActionRegistry(campaignChangeActions({ now: () => clock.now })),
        now: () => clock.now,
      }),
      now: () => clock.now,
    });
    const videos = createAdVideos({
      connections,
      readRange: (key, start, length) =>
        storage.readRange(
          assertKeyInBusiness(key, getContext().requireBusinessId()),
          start,
          length,
        ),
      files: options.files ?? { fetch: () => Promise.reject(new Error('No download expected')) },
      now: () => clock.now,
    });
    const publisher = createCampaignPublisher({
      ...checks,
      images,
      videos,
      sleep: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    });
    return [
      metaAdImagesSendHandler(images),
      metaAdVideoHandler(videos),
      metaCampaignPublishHandler(publisher),
      metaCampaignStartHandler(publisher),
      metaCampaignDeleteHandler(publisher),
      metaCampaignPauseHandler(control),
      metaCampaignChangeHandler(control),
      ...metaCampaignSyncHandlers(sync),
    ];
  };
  const metaJobs =
    meta === undefined
      ? []
      : [
          metaAssetsSyncHandler(meta.connections),
          metaTokenHealthHandler(meta.connections),
          metaDataDeletionHandler(meta.connections, meta.store),
          metaLeadProcessHandler(meta.leads),
          metaLeadsSafetyNetHandler(meta.leads),
          metaLeadsCleanupHandler(meta.leads),
          ...eventHandlers(options.eventConsumers?.(database) ?? [], () => clock.now),
          leadFollowUpHandler(),
          ...metaJobsOf(meta),
        ];
  const jobs = [
    ...metaJobs,
    invitationEmailHandler({
      email: captureEmail,
      webAppUrl: 'http://app.test',
      now: () => clock.now,
    }),
    emailAlertHandler({ email: captureEmail, webAppUrl: 'http://app.test' }),
    testBroadcastHandler,
    approvalExpireHandler(() => clock.now),
    scheduledTaskChangeHandler(() => clock.now),
  ];
  const deliverEmails = async (maxAttempts = 1) => {
    for (const businessId of businesses) {
      await deliverOutbox(
        businessId,
        jobs,
        { database, logger, errorReporter: noopErrorReporter },
        () => clock.now,
        maxAttempts,
      );
    }
  };

  const rateLimits = options.rateLimits ?? withoutBusinessCreateLimit(createMemoryRateLimitStore());
  const aiProvider = createFakeProvider();
  const queues = createQueues({ redisUrl: requireEnv('REDIS_URL'), prefix: `test-api-${run}` });
  const ai = createAi({
    // Its own pause flag: the real one is one row for the whole deployment.
    database: withPrivateAiPause(
      database,
      options.aiPaused === true ? { since: '2026-12-16T00:00:00.000Z' } : undefined,
    ),
    provider: aiProvider,
    logger,
    errorReporter: noopErrorReporter,
    rateLimits,
    now: () => clock.now,
  });
  const actions = apiActionRegistry({
    platform: database.platform,
    ai,
    queues,
    campaignDrafts:
      meta?.campaignDrafts ?? createCampaignDrafts({ connections: null, now: () => clock.now }),
    website: createWebsiteModule({
      sites: createSitesPublishedStorageFromEnv(),
      ...(options.websiteDomains === undefined ? {} : { checks: options.websiteDomains.checks }),
    }),
    now: () => clock.now,
  });

  const accounts: AccountDependencies = {
    signIn: signIn.adapter,
    identity: database.identity,
    platform: database.platform,
    consentAudit: database.consentAudit,
    siteHosts: createSiteHostStore(database),
    ...(options.websiteDomains === undefined ? {} : { websiteDomains: options.websiteDomains }),
    publicForms: {
      tokenKey: Buffer.alloc(32, 7),
      ...(options.publicFormLimits === undefined ? {} : { limits: options.publicFormLimits }),
    },
    metricsRollup: database.metricsRollup,
    userIdempotency: database.userIdempotency,
    rateLimits,
    ai,
    queues,
    storage,
    gateway: createGateway({ platform: database.platform, actions, now: () => clock.now }),
    approvals: createApprovals({
      database,
      platform: database.platform,
      actions,
      now: () => clock.now,
    }),
    notifications: createNotifications(() => clock.now),
    ...(meta === undefined
      ? {}
      : {
          vault: meta.vault,
          metaConnections: meta.connections,
          metaCallbacks: {
            store: meta.store,
            appSecret: TEST_CONFIG.appSecret,
            webAppUrl: 'http://app.test',
            supportEmail: () => Promise.resolve('support@example.com'),
          },
          metaLeadForms: meta.leadForms,
          metaLeads: meta.leads,
          campaignDrafts: meta.campaignDrafts,
          metaWebhook: {
            store: meta.webhookStore,
            appSecret: TEST_CONFIG.appSecret,
            verifyToken: TEST_WEBHOOK_VERIFY_TOKEN,
          },
        }),
    ...(options.forwarder === undefined
      ? {}
      : {
          forwarder: {
            mode: options.forwarder.mode,
            keys: options.forwarder.keys,
            store: createMetaForwarderStore(database),
          },
        }),
    now: () => clock.now,
    generalRateLimits: options.generalRateLimits ?? {
      perIpPerMinute: 1_000_000,
      perUserPerMinute: 1_000_000,
    },
  };
  const app = createApp({
    config: { corsOrigins: ['http://localhost:3000'], trustProxyHops: options.trustProxyHops ?? 0 },
    apiDocs: true,
    logger,
    ...(options.capture === true
      ? {
          errorReporter: {
            enabled: true,
            captureException: (error: unknown, context: unknown) => {
              reported.push({ error, context });
            },
            close: () => Promise.resolve(),
          },
        }
      : {}),
    readiness: { database: () => Promise.resolve(), redis: () => Promise.resolve() },
    database: trackingDatabase,
    accounts,
  });

  const user = (label: string): TestUser => {
    const sub = `${run}-${label}`;
    const email = `${label}.${run}@example.com`;
    const issue = (claims: Partial<TestTokenClaims> = {}) =>
      signIn.issueToken({
        ...{ sub, email, name: `User ${label}` },
        // Longer than the slowest test file on a busy machine: a token of 5 minutes ran out in one that took 301 seconds.
        expiresInSeconds: 3600,
        ...claims,
      });
    return {
      sub,
      email,
      name: `User ${label}`,
      token: issue(),
      staleToken: issue({ lastSignInAt: new Date(Date.now() - 30 * 60_000) }),
      issue,
    };
  };

  const invitationTokenFor = async (email: string): Promise<string> => {
    await deliverEmails();
    const message = emails.filter((m) => m.to === email).at(-1);
    const token = /#token=(\S+)/.exec(message?.text ?? '')?.[1];
    if (token === undefined) throw new Error(`no invitation email for ${email}`);
    return token;
  };

  return {
    app,
    database,
    emails,
    run,
    clock,
    ai,
    aiProvider,
    queues,
    storage,
    accounts,
    meta,
    logs,
    reported,
    user,
    async createBusiness(owner, name = `Business ${run}`) {
      const res = await request(app)
        .post('/api/v1/businesses')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ name });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body as BusinessResponse;
    },
    async addMember(businessId, by, member, role) {
      const invite = await request(app)
        .post(`/api/v1/businesses/${businessId}/invitations`)
        .set('Authorization', `Bearer ${by.token}`)
        .send({ email: member.email, role });
      expect(invite.status, JSON.stringify(invite.body)).toBe(201);
      const accept = await request(app)
        .post('/api/v1/invitations/accept')
        .set('Authorization', `Bearer ${member.token}`)
        .send({ token: await invitationTokenFor(member.email) });
      expect(accept.status, JSON.stringify(accept.body)).toBe(200);
      const list = await request(app)
        .get(`/api/v1/businesses/${businessId}/members?limit=100`)
        .set('Authorization', `Bearer ${by.token}`);
      const found = (list.body as { data: Member[] }).data.find((m) => m.email === member.email);
      if (found === undefined) throw new Error('member not listed');
      return found;
    },
    deliverEmails,
    invitationTokenFor,
    async close() {
      for (const name of ['default', 'ai'] as const) {
        await queues.get(name).obliterate({ force: true });
      }
      await queues.close();
      await database.close();
    },
  };
}

/** Asserts the one error format with `code` and nothing else in the body. */
export function expectError(
  res: { status: number; body: unknown },
  status: number,
  code: string,
  reason?: string,
): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  const body = res.body as { error: { code: string; details?: { reason?: string } } };
  expect(Object.keys(body)).toEqual(['error']);
  expect(body.error.code).toBe(code);
  if (reason !== undefined) expect(body.error.details?.reason).toBe(reason);
}
