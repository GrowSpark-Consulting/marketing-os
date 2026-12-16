/** POST /api/v1/invitations/accept: any signed-in user; rate-limited by user and IP. */
import { Router } from 'express';
import { authenticate } from '../auth/authenticate.js';
import { RATE_LIMITS, rateLimit } from '../auth/rate-limit.js';
import type { RouteDependencies } from './deps.js';
import { acceptInvitationHandler } from './invitations.js';

export function invitationsRouter(deps: RouteDependencies): Router {
  const router = Router();
  router.post(
    '/accept',
    authenticate(deps),
    rateLimit(deps.rateLimits, RATE_LIMITS.invitationAccept),
    acceptInvitationHandler(deps),
  );
  return router;
}
