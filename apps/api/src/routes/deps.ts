/**
 * What the sign-in, business, member, invitation, AI and job routes need. server.ts passes the real
 * implementations; tests pass the test sign-in adapter and an in-memory rate-limit store.
 */
import type { KeyObject } from 'node:crypto';
import type { Ai } from '@marketing-os/ai';
import type { Logger, SignInAdapter, TenantDatabase } from '@marketing-os/core';
import type {
  ConsentAuditStore,
  IdentityStore,
  MetricsRollupStore,
  PlatformStore,
  UserIdempotencyStore,
} from '@marketing-os/db';
import type { MetaCallbackStore } from '@marketing-os/db/meta-callbacks';
import type { MetaForwarderStore } from '@marketing-os/db/meta-forwarder';
import type { MetaWebhookStore } from '@marketing-os/db/meta-webhooks';
import type { SiteHostStore } from '@marketing-os/db/site-hosts';
import type { PublicFormLimits } from '../modules/website/public-forms.js';
import type {
  Approvals,
  CampaignDrafts,
  Gateway,
  LeadForms,
  MetaConnections,
  MetaLeads,
  NotificationsService,
} from '@marketing-os/gateway';
import type { Queues } from '@marketing-os/queue';
import type { Storage } from '@marketing-os/storage';
import type { Vault } from '@marketing-os/vault';
import type { GeneralRateLimits, RateLimitStore } from '../auth/rate-limit.js';
import type { WebsiteDomainDependencies } from '../modules/website/domains.js';

export interface AccountDependencies {
  /** Undefined when sign-in is not configured (no Clerk keys locally): routes answer 503. */
  signIn: SignInAdapter | undefined;
  identity: IdentityStore;
  /** Platform settings and the approval rules (read only here). */
  platform: Pick<PlatformStore, 'getSetting' | 'listActionPolicies'>;
  /** The counts of the consent audit (D37), one business at a time. */
  consentAudit: ConsentAuditStore;
  /** Works out the daily numbers of the main dashboard (D45), one business at a time. */
  metricsRollup: MetricsRollupStore;
  /** Idempotency-Key storage for POST /businesses and POST /invitations/accept (D15). */
  userIdempotency: UserIdempotencyStore;
  rateLimits: RateLimitStore;
  /** General limits by IP and by user (day 7). Default: GENERAL_RATE_LIMITS; tests raise them. */
  generalRateLimits?: GeneralRateLimits;
  /** The AI layer (usage, estimates, notice choices, admission of AI work). */
  ai: Ai;
  /** BullMQ queues: reading job states. */
  queues: Queues;
  /** The action gateway (day 6): every important action, the AI test included. */
  gateway: Gateway;
  /** The Approvals inbox (day 6). */
  approvals: Approvals;
  /** The signed-in member's notifications (day 6). */
  notifications: NotificationsService;
  /**
   * The vault, for Week 2's connect routes (CONNECTED_ACCOUNT_CHANGE). Its onChange hook writes the
   * activity log and the Owners' email alert (day 6).
   */
  vault?: Vault;
  /**
   * Connect with Facebook (day 13): the gateway's MetaConnections service, built with the vault and
   * the Meta client. Without it the Meta routes answer 503 meta_not_configured.
   */
  metaConnections?: MetaConnections;
  /**
   * Meta's deauthorise and data-deletion callbacks and the public status page (day 13). Without it
   * they answer 503 meta_not_configured.
   */
  metaCallbacks?: MetaCallbackDependencies;
  /**
   * Lead forms and the Page lead subscription (day 16): the gateway's LeadForms service (vault, Meta
   * client and the Page claim of `@marketing-os/db/meta-webhooks`). Without it those routes answer 503.
   */
  metaLeadForms?: LeadForms;
  /** The leads inbox and the webhook's intake (day 16). Without it those routes answer 503. */
  metaLeads?: MetaLeads;
  /**
   * The campaign wizard's drafts (day 17, D26). Without it drafts still work; the targeting search
   * answers 503 meta_not_configured.
   */
  campaignDrafts?: CampaignDrafts;
  /** Meta's lead webhook (day 16). Without it GET and POST /webhooks/meta answer 503. */
  metaWebhook?: MetaWebhookDependencies;
  /** The forwarder of a shared Meta app (day 22). Without it (the default) its routes answer 404. */
  forwarder?: ForwarderDependencies;
  /**
   * Object storage (packages/storage, D20): brochure uploads (day 9), the media library (day 12) and
   * later files. Without it (or without STORAGE_ENDPOINT) file routes answer 503.
   */
  storage?: Storage;
  /** From a host name to the business and site shown there, for public website addresses (D38). */
  siteHosts: SiteHostStore;
  /** Developer B's website domains (Week 4 day 26). Without it the domain routes that need Vercel answer 503. */
  websiteDomains?: WebsiteDomainDependencies;
  /**
   * Developer B's public form endpoint (Week 4 day 27): the key of the start tokens (FORMS_TOKEN_SECRET) and the limits.
   * Without it, or with a null key, the public form routes answer 503.
   */
  publicForms?: { tokenKey: Buffer | null; limits?: PublicFormLimits };
  /** Clock, for tests. Default: the system clock. */
  now?: () => Date;
}

export interface MetaCallbackDependencies {
  /** The one cross-business read of Meta connections (packages/db, meta-callbacks.ts). */
  store: MetaCallbackStore;
  /** Our Meta app secret, to verify signed_request. Platform config; never logged. */
  appSecret: string;
  /** Base URL of the web app, without a trailing slash (the status page). */
  webAppUrl: string;
  /** Platform setting support.email (SUPPORT_EMAIL_SETTING); null until set. */
  supportEmail: () => Promise<string | null>;
}

export interface MetaWebhookDependencies {
  /** The one Page → business read (packages/db, meta-webhooks.ts; approved exception, D23). */
  store: MetaWebhookStore;
  /** Our Meta app secret: X-Hub-Signature-256. Platform config; never logged. */
  appSecret: string;
  /** META_WEBHOOK_VERIFY_TOKEN, for the GET handshake; null when not set (503). Never logged. */
  verifyToken: string | null;
}

/** Day 22 (D23): this deployment shares its Meta app with others. Not there: it does not. */
export interface ForwarderDependencies {
  mode: 'hub' | 'spoke';
  store: MetaForwarderStore;
  /** Whose signed calls are taken: on a hub every spoke, on a spoke only itself. Platform secrets. */
  keys: ReadonlyMap<string, KeyObject>;
}

export interface RouteDependencies extends AccountDependencies {
  database: TenantDatabase;
  logger: Logger;
  storage: Storage;
  now: () => Date;
  generalRateLimits: GeneralRateLimits;
}
