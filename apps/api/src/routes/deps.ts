/**
 * What the sign-in, business, member, invitation, AI and job routes need. server.ts passes the real
 * implementations; tests pass the test sign-in adapter and an in-memory rate-limit store.
 */
import type { Ai } from '@marketing-os/ai';
import type { Logger, SignInAdapter, TenantDatabase } from '@marketing-os/core';
import type { IdentityStore, UserIdempotencyStore } from '@marketing-os/db';
import type { MetaCallbackStore } from '@marketing-os/db/meta-callbacks';
import type {
  Approvals,
  Gateway,
  MetaConnections,
  NotificationsService,
} from '@marketing-os/gateway';
import type { Queues } from '@marketing-os/queue';
import type { Storage } from '@marketing-os/storage';
import type { Vault } from '@marketing-os/vault';
import type { GeneralRateLimits, RateLimitStore } from '../auth/rate-limit.js';

export interface AccountDependencies {
  /** Undefined when sign-in is not configured (no Clerk keys locally): routes answer 503. */
  signIn: SignInAdapter | undefined;
  identity: IdentityStore;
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
   * Object storage (packages/storage, D20): brochure uploads (day 9), the media library (day 12) and
   * later files. Without it (or without STORAGE_ENDPOINT) file routes answer 503.
   */
  storage?: Storage;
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

export interface RouteDependencies extends AccountDependencies {
  database: TenantDatabase;
  logger: Logger;
  storage: Storage;
  now: () => Date;
  generalRateLimits: GeneralRateLimits;
}
