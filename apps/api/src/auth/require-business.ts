/**
 * requireBusiness (Week 1 plan day 3; D5): the signed-in user must have an active membership in the
 * business named by `{businessId}` in the URL, and the business must not be deleted. Otherwise 404
 * NOT_FOUND with no data, never 403 (CLAUDE.md rule 4): a non-member cannot tell whether the business
 * exists. On success the request context gets the business ID and role, so `getContext().db` is that
 * business's tenant client.
 */
import type { Role } from '@marketing-os/contracts';
import { ContextError, getContext, NotFoundError, type TenantDatabase } from '@marketing-os/core';
import type { RequestHandler } from 'express';
import { authOf } from './auth-state.js';
import { rememberLock } from './refuse-while-locked.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireBusiness(database: TenantDatabase): RequestHandler<{ businessId: string }> {
  return async (req, _res, next) => {
    const { businessId } = req.params;
    if (!UUID.test(businessId)) throw new NotFoundError();
    const { userId } = authOf(req);
    const db = database.forBusiness(businessId);
    const [membership, business] = await Promise.all([
      db.membership.findFirst({ where: { userId, status: 'active' }, select: { role: true } }),
      db.business.findFirst({ where: { deletedAt: null }, select: { deletionDueAt: true } }),
    ]);
    if (membership === null || business === null) throw new NotFoundError();
    getContext().setBusiness({ businessId, role: membership.role });
    rememberLock(business.deletionDueAt);
    next();
  };
}

/** The caller's role in the current business (set by requireBusiness). */
export function currentRole(): Role {
  const { role } = getContext();
  if (role === undefined) throw new ContextError('No role: requireBusiness must run first.');
  return role;
}
