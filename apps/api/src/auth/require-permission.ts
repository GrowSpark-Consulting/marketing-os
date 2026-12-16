/**
 * requirePermission(name) (Week 1 plan day 3; D2; CLAUDE.md rule 11): the role set by requireBusiness
 * must have the permission in the permission map (packages/contracts, permissions.ts). The caller is
 * a member at this point, so a missing permission is 403 FORBIDDEN, not 404.
 */
import { hasPermission, type Permission } from '@marketing-os/contracts';
import { ContextError, ForbiddenError, getContext } from '@marketing-os/core';
import type { RequestHandler } from 'express';

export function requirePermission(permission: Permission): RequestHandler {
  return (_req, _res, next) => {
    const { role } = getContext();
    if (role === undefined) {
      throw new ContextError('requirePermission needs requireBusiness to run first.');
    }
    if (!hasPermission(role, permission)) {
      throw new ForbiddenError('Your role does not allow this.', {
        details: { reason: 'role_not_allowed' },
      });
    }
    next();
  };
}
