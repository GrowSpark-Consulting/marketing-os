/**
 * GET /api/v1/me (Week 1 plan day 3): the signed-in user's profile and every business they belong to,
 * with their role in each.
 */
import { meResponseSchema } from '@marketing-os/contracts';
import { UnauthenticatedError } from '@marketing-os/core';
import { Router } from 'express';
import { authOf } from '../auth/auth-state.js';
import { signedIn } from '../auth/authenticate.js';
import { sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

export function meRouter(deps: RouteDependencies): Router {
  const router = Router();
  router.use(...signedIn(deps));
  router.get('/', async (req, res) => {
    const { userId } = authOf(req);
    const [user, businesses] = await Promise.all([
      deps.identity.getUser(userId),
      deps.identity.listBusinessesForUser(userId),
    ]);
    if (user === null) throw new UnauthenticatedError();
    sendJson(res, meResponseSchema, {
      user: { id: user.id, email: user.email, name: user.name },
      businesses: businesses.map((b) => ({
        id: b.businessId,
        name: b.name,
        slug: b.slug,
        role: b.role,
        ...(b.deletionDueAt === null ? {} : { deletion: { dueAt: b.deletionDueAt.toISOString() } }),
      })),
    });
  });
  return router;
}
