/**
 * POST /api/v1/invitations/accept: any signed-in user; rate-limited by user and IP; accepts an
 * Idempotency-Key (D15).
 */
import { Router } from 'express';
import { authenticate } from '../auth/authenticate.js';
import { RATE_LIMITS, rateLimit } from '../auth/rate-limit.js';
import { userIdempotency } from '../middleware/idempotency.js';
import type { RouteDependencies } from './deps.js';
import { acceptInvitationHandler } from './invitations.js';

export function invitationsRouter(deps: RouteDependencies): Router {
  const router = Router();
  router.post(
    '/accept',
    authenticate(deps),
    rateLimit(deps.rateLimits, RATE_LIMITS.invitationAccept),
    userIdempotency(deps.userIdempotency, deps.now, deps.logger),
    acceptInvitationHandler(deps),
  );
  return router;
}
