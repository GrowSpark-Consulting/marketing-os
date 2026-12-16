/**
 * What the sign-in, business, member and invitation routes need. server.ts passes the real
 * implementations; tests pass the test sign-in adapter and an in-memory rate-limit store.
 */
import type { EmailSender, SignInAdapter, TenantDatabase } from '@marketing-os/core';
import type { IdentityStore } from '@marketing-os/db';
import type { RateLimitStore } from '../auth/rate-limit.js';

export interface AccountDependencies {
  /** Undefined when sign-in is not configured (no Clerk keys locally): routes answer 503. */
  signIn: SignInAdapter | undefined;
  identity: IdentityStore;
  rateLimits: RateLimitStore;
  email: EmailSender;
  /** Base URL of the web app, without a trailing slash (links in emails). */
  webAppUrl: string;
  /** Clock, for tests. Default: the system clock. */
  now?: () => Date;
}

export interface RouteDependencies extends AccountDependencies {
  database: TenantDatabase;
  now: () => Date;
}
