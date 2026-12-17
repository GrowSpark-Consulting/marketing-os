/**
 * GET /businesses/{businessId}/members, PATCH and DELETE /businesses/{businessId}/members/{memberId}
 * (Week 1 plan day 3). `memberId` is the membership ID.
 *
 * Changes run in a serializable transaction so "at least one Owner" holds even when two Owners
 * demote or remove each other at the same moment.
 */
import {
  listMembersQuerySchema,
  memberListSchema,
  memberSchema,
  updateMemberRequestSchema,
} from '@marketing-os/contracts';
import { getContext, NotFoundError, recordActivity } from '@marketing-os/core';
import { runSerializable, type TenantTransaction } from '@marketing-os/db';
import type { Request, RequestHandler } from 'express';
import { currentRole } from '../auth/require-business.js';
import { assertRecentLogin } from '../auth/require-recent-login.js';
import { parseInput, sendJson, sendNoContent } from '../http.js';
import {
  assertCanGrant,
  assertCanManage,
  isOwnershipChange,
  lastOwnerError,
} from '../services/membership-rules.js';
import { toMember } from './mappers.js';
import type { RouteDependencies } from './deps.js';

type MemberParams = { businessId: string; memberId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const userFields = { user: { select: { email: true, name: true } } } as const;

/** The active membership `memberId` of the current business, or 404. */
async function activeMember(tx: TenantTransaction, memberId: string) {
  if (!UUID.test(memberId)) throw new NotFoundError();
  const member = await tx.membership.findFirst({
    where: { id: memberId, status: 'active' },
    include: userFields,
  });
  if (member === null) throw new NotFoundError();
  return member;
}

async function otherActiveOwners(tx: TenantTransaction, memberId: string): Promise<number> {
  return tx.membership.count({
    where: { role: 'owner', status: 'active', id: { not: memberId } },
  });
}

export const listMembersHandler: RequestHandler = async (req, res) => {
  const query = parseInput(listMembersQuerySchema, req.query);
  const rows = await getContext().db.membership.findMany({
    where: {
      status: 'active',
      ...(query.cursor === undefined ? {} : { id: { gt: query.cursor } }),
    },
    include: userFields,
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  sendJson(res, memberListSchema, {
    data: page.map(toMember),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  });
};

export function updateMemberHandler(_deps: RouteDependencies): RequestHandler<MemberParams> {
  return async (req: Request<MemberParams>, res) => {
    const { role: next } = parseInput(updateMemberRequestSchema, req.body);
    const actor = currentRole();
    const updated = await runSerializable(getContext().db, async (tx) => {
      const member = await activeMember(tx, req.params.memberId);
      assertCanManage(actor, member.role);
      assertCanGrant(actor, next);
      if (member.role === next) return member;
      if (isOwnershipChange(member.role, next)) assertRecentLogin(req);
      if (member.role === 'owner' && (await otherActiveOwners(tx, member.id)) === 0) {
        throw lastOwnerError();
      }
      const changed = await tx.membership.update({
        where: { id: member.id },
        data: { role: next },
        include: userFields,
      });
      await recordActivity(
        'member.role_changed',
        { type: 'membership', id: member.id },
        null,
        { userId: member.userId, from: member.role, to: next },
        tx,
      );
      return changed;
    });
    sendJson(res, memberSchema, toMember(updated));
  };
}

export function removeMemberHandler(deps: RouteDependencies): RequestHandler<MemberParams> {
  return async (req: Request<MemberParams>, res) => {
    const actor = currentRole();
    await runSerializable(getContext().db, async (tx) => {
      const member = await activeMember(tx, req.params.memberId);
      assertCanManage(actor, member.role);
      if (isOwnershipChange(member.role, undefined)) assertRecentLogin(req);
      if (member.role === 'owner' && (await otherActiveOwners(tx, member.id)) === 0) {
        throw lastOwnerError();
      }
      // Soft delete (CLAUDE.md rule 19): access ends now; the row stays for undo and history.
      await tx.membership.update({
        where: { id: member.id },
        data: { status: 'removed', removedAt: deps.now() },
      });
      await recordActivity(
        'member.removed',
        { type: 'membership', id: member.id },
        null,
        { userId: member.userId, role: member.role },
        tx,
      );
    });
    sendNoContent(res);
  };
}
