/**
 * Connected-account changes (CLAUDE.md rule 12; V1 plan 9.7; D13). Connecting, replacing or
 * disconnecting a Meta, Google, LinkedIn or WhatsApp account needs the Owner role AND a recent
 * sign-in. Week 2 connect routes MUST be declared in the route registry (business-routes.ts) with:
 *
 *   { operation: 'connectMeta', method: 'POST', path: '/connections/meta', ...CONNECTED_ACCOUNT_CHANGE }
 *
 * The router then runs requirePermission('business.owner') and requireRecentLogin() before the
 * handler, and refuses to start if a `business.owner` route lacks `recentLogin: true`. The vault
 * checks the same two facts again from the request context before it changes a secret.
 *
 * A route outside the registry (none should exist) uses requireConnectedAccountChange() instead.
 */
import type { RequestHandler } from 'express';
import { requirePermission } from './require-permission.js';
import { requireRecentLogin } from './require-recent-login.js';

export const CONNECTED_ACCOUNT_CHANGE = {
  permission: 'business.owner',
  recentLogin: true,
} as const;

/** The same checks as middleware: Owner (403 role_not_allowed), then recent sign-in (403 reauth_required). */
export function requireConnectedAccountChange(): RequestHandler[] {
  return [requirePermission(CONNECTED_ACCOUNT_CHANGE.permission), requireRecentLogin()];
}
