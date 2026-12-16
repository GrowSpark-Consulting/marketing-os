/**
 * Membership rules (D2; Week 1 plan day 3), as pure functions so they are tested on their own:
 *
 * - Nobody grants a role higher than their own (invitations and role changes).
 * - An Admin cannot change or remove an Owner (an Owner outranks an Admin).
 * - Granting or taking away the Owner role, and removing an Owner, need a recent sign-in: they are
 *   ownership changes (CLAUDE.md rule 12, "transfer ownership").
 * - A business always keeps at least one Owner (checked against the database in a serializable
 *   transaction by the route, see lastOwnerError).
 */
import { roleRank, type Role } from '@marketing-os/contracts';
import { ConflictError, ForbiddenError } from '@marketing-os/core';

function roleNotAllowed(message: string): ForbiddenError {
  return new ForbiddenError(message, { details: { reason: 'role_not_allowed' } });
}

/** The actor may grant `role` (invite with it, or change someone to it). */
export function assertCanGrant(actor: Role, role: Role): void {
  if (roleRank(role) > roleRank(actor)) {
    throw roleNotAllowed('You cannot give a role higher than your own.');
  }
}

/** The actor may change or remove a member who has `target`. */
export function assertCanManage(actor: Role, target: Role): void {
  if (roleRank(target) > roleRank(actor)) {
    throw roleNotAllowed('You cannot change or remove a member with a higher role than yours.');
  }
}

/** Ownership changes need a recent sign-in. */
export function isOwnershipChange(target: Role, next: Role | undefined): boolean {
  return target === 'owner' || next === 'owner';
}

export function lastOwnerError(): ConflictError {
  return new ConflictError('A business must keep at least one Owner.', {
    details: { reason: 'last_owner' },
  });
}
