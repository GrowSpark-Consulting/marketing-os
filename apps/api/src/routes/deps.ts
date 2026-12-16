/**
 * What the sign-in, business, member, invitation, AI and job routes need. server.ts passes the real
 * implementations; tests pass the test sign-in adapter and an in-memory rate-limit store.
 */
import type { Ai } from '@marketing-os/ai';
import type { SignInAdapter, TenantDatabase } from '@marketing-os/core';
import type { IdentityStore } from '@marketing-os/db';
import type { Queues } from '@marketing-os/queue';
import type { Vault } from '@marketing-os/vault';
import type { RateLimitStore } from '../auth/rate-limit.js';

export interface AccountDependencies {
  /** Undefined when sign-in is not configured (no Clerk keys locally): routes answer 503. */
  signIn: SignInAdapter | undefined;
  identity: IdentityStore;
  rateLimits: RateLimitStore;
  /** The AI layer (usage, estimates, notice choices, admission of AI work). */
  ai: Ai;
  /** BullMQ queues: queueing AI work and reading job states. */
  queues: Queues;
  /**
   * The vault, for Week 2's connect routes (CONNECTED_ACCOUNT_CHANGE). Its onChange hook writes the
   * activity log and the Owners' email alert (day 6).
   */
  vault?: Vault;
  /** Clock, for tests. Default: the system clock. */
  now?: () => Date;
}

export interface RouteDependencies extends AccountDependencies {
  database: TenantDatabase;
  now: () => Date;
}
