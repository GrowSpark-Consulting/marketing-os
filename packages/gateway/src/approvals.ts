/**
 * The Approvals inbox (Week 1 plan day 6; V1 plan 9.7; contracts shared/approvals.ts).
 *
 * - list: pending first, then the rest, each newest first; or one status.
 * - approve: the approval must be pending and not expired; the action is checked again (still
 *   registered, input still valid, the requester still a member allowed to ask for it, consent and
 *   the action's own check). Then ONE conditional update moves it from `pending` to `approved`, and
 *   in the same transaction the exact stored input is queued as job `action-<approvalId>`. A second
 *   click finds it no longer pending (409 approval_not_pending) and queues nothing.
 * - reject (a note is required) and cancel (the requester, or an Owner or Admin) work the same way.
 *
 * - A campaign (day 21, D31) or another record that changed since it was sent cannot be approved: the approval is closed as
 *   `cancelled` and `stale`, its draft opens again, and the person who asked is told to look at it again.
 *
 * An action on ads must still fit the ad account's monthly spend limit (D27), checked again in that
 * transaction.
 *
 * Only a member decides: the AI and the system never approve, reject or cancel.
 */
import {
  hasPermission,
  type Approval as ApprovalView,
  type ApprovalConflictReason,
  type ApprovalStatus,
  type Role,
} from '@marketing-os/contracts';
import {
  ConflictError,
  ForbiddenError,
  getContext,
  NotFoundError,
  recordActivity,
  ValidationError,
  type TenantDatabase,
} from '@marketing-os/core';
import type { Approval } from '@marketing-os/db';
import { enqueueInTransaction } from '@marketing-os/queue';
import type { ActionRegistry } from './actions.js';
import { holdMonthlyLimit } from './ad-guardrails.js';
import { contactConsent, type ConsentFilter } from './consent.js';
import {
  logRefusal,
  parseActionInput,
  recipientMetadata,
  runChecks,
  type Checked,
} from './gateway.js';
import { expireApproval } from './jobs/approval-expire.js';
import {
  isChecklistConflict,
  isDraftChanged,
  isOnHoldConflict,
  releaseCampaign,
} from './meta/campaign-store.js';
import { approvedType, notifyUsers } from './notifications.js';
import { policyOf, type PolicySource } from './policy-table.js';
import { assertPolicyAllows, roleOf } from './policy.js';
import { GatewayRefusal, refusal } from './refusal.js';
import { asSystem } from './system-context.js';

export interface ApprovalsOptions {
  /** For work done as the system (an approval found expired while someone tries to decide). */
  database: TenantDatabase;
  /** `database.platform`: the policy table (D39), read again on approve. */
  platform: PolicySource;
  actions: ActionRegistry;
  /** The consent filter, run again on approve (consent may be withdrawn while it waits). */
  consent?: ConsentFilter;
  now?: () => Date;
}

export interface ListApprovalsInput {
  status?: ApprovalStatus;
  cursor?: string;
  limit: number;
}

export interface Approvals {
  list(input: ListApprovalsInput): Promise<{ data: ApprovalView[]; nextCursor: string | null }>;
  get(approvalId: string): Promise<ApprovalView>;
  approve(approvalId: string, note?: string): Promise<ApprovalView>;
  reject(approvalId: string, note: string): Promise<ApprovalView>;
  cancel(approvalId: string): Promise<ApprovalView>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Pending-first cursor: `p.<id>` while in the pending group, `o.<id>` after it. */
const CURSOR = /^([po])\.([0-9a-f-]{36})$/i;

const detailsSchemaGuard = (value: unknown): { label: string; value: string }[] =>
  Array.isArray(value)
    ? value.flatMap((item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as { label?: unknown }).label === 'string' &&
        typeof (item as { value?: unknown }).value === 'string'
          ? [{ label: (item as { label: string }).label, value: (item as { value: string }).value }]
          : [],
      )
    : [];

/** Names of these users (name, else email), for members of the current business. */
export async function userNames(userIds: Iterable<string>): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const members = await getContext().db.membership.findMany({
    where: { userId: { in: ids } },
    select: { userId: true, user: { select: { name: true, email: true } } },
  });
  return new Map(members.map((m) => [m.userId, m.user.name ?? m.user.email]));
}

async function toViews(rows: readonly Approval[]): Promise<ApprovalView[]> {
  const names = await userNames(
    rows.flatMap((row) =>
      [row.requestedByUserId, row.decidedByUserId].filter((id): id is string => id !== null),
    ),
  );
  return rows.map((row) => ({
    id: row.id,
    actionType: row.actionType,
    status: row.status,
    title: row.title,
    summary: row.summary,
    details: detailsSchemaGuard(row.details),
    requestedBy: {
      type: row.requestedByType,
      userId: row.requestedByUserId,
      name: row.requestedByUserId === null ? null : (names.get(row.requestedByUserId) ?? null),
    },
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    decidedBy:
      row.decidedByUserId === null
        ? null
        : { userId: row.decidedByUserId, name: names.get(row.decidedByUserId) ?? null },
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
    jobId: row.jobId,
    stale: row.stale,
  }));
}

function conflict(reason: ApprovalConflictReason, status: ApprovalStatus, message: string) {
  return new ConflictError(message, { details: { reason, status } });
}

/** What a draft that changed is a draft of. */
const WHAT: readonly (readonly [prefix: string, name: string])[] = [
  ['meta.', 'campaign'],
  ['site.', 'website'],
  ['domain.', 'website'],
  ['whatsapp.', 'broadcast'],
  ['email.', 'broadcast'],
  ['social.content_plan.', 'plan'],
  ['blog.topic_plan.', 'plan'],
  ['social.', 'post'],
  ['automation.', 'automation'],
];
const what = ({ actionType }: Pick<Approval, 'actionType'>) =>
  WHAT.find(([prefix]) => actionType.startsWith(prefix))?.[1] ?? 'draft';

function notPending(status: ApprovalStatus) {
  return conflict('approval_not_pending', status, `This approval is already ${status}.`);
}

async function load(approvalId: string): Promise<Approval> {
  if (!UUID.test(approvalId)) throw new NotFoundError();
  const row = await getContext().db.approval.findFirst({ where: { id: approvalId } });
  if (row === null) throw new NotFoundError();
  return row;
}

/** Only a signed-in member decides (CLAUDE.md rule 21: the AI never approves its own actions). */
function decider(): string {
  const ctx = getContext();
  if (ctx.actorType !== 'user' || ctx.userId === undefined) {
    throw new ForbiddenError('Only a member can decide on an approval.', {
      details: { reason: 'role_not_allowed' },
    });
  }
  return ctx.userId;
}

/**
 * Approve and reject: an Owner or Admin (D2, `approvals.decide`). The API route checks it too; this
 * keeps the service safe when another module calls it directly.
 */
async function approver(): Promise<string> {
  const userId = decider();
  const role = await roleOf(userId);
  if (role === undefined || !hasPermission(role, 'approvals.decide')) {
    throw new ForbiddenError(undefined, { details: { reason: 'role_not_allowed' } });
  }
  return userId;
}

export function createApprovals(options: ApprovalsOptions): Approvals {
  const consent = options.consent ?? contactConsent;
  const now = options.now ?? (() => new Date());

  async function view(approvalId: string): Promise<ApprovalView> {
    const [row] = await toViews([await load(approvalId)]);
    if (row === undefined) throw new NotFoundError();
    return row;
  }

  /** A pending approval past its expiry is expired now, and the caller is told. */
  async function refuseIfExpired(row: Approval, at: Date): Promise<void> {
    if (row.expiresAt > at) return;
    await asSystem(options.database, () => expireApproval(row.id, at));
    throw conflict('approval_expired', 'expired', 'This approval has expired.');
  }

  /**
   * Re-checks the action on approve; returns its validated input (for an action that messages
   * contacts, only those still allowed now). Throws a GatewayRefusal.
   */
  async function recheck(row: Approval): Promise<Checked> {
    const action = options.actions.get(row.actionType);
    if (action === undefined) {
      throw refusal('unknown_action', new Error('unknown_action'));
    }
    const input = parseActionInput(action, row.payload);
    let role: Role | undefined;
    if (row.requestedByUserId !== null) {
      role = await roleOf(row.requestedByUserId);
      if (role === undefined) throw refusal('no_member', new Error('no_member'));
      if (!hasPermission(role, action.permission)) {
        throw refusal('role_not_allowed', new Error('role_not_allowed'));
      }
    }
    await assertPolicyAllows(await policyOf(options.platform, action), row.requestedByType, role);
    return runChecks(action, input, consent, now());
  }

  /** Sends the requester an "approval.decided" notification (not to themselves). */
  async function tellRequester(
    row: Approval,
    title: string,
    body: string,
    tx: Parameters<typeof notifyUsers>[2],
    type = 'approval.decided',
  ): Promise<void> {
    if (row.requestedByUserId === null || row.requestedByUserId === getContext().userId) return;
    await notifyUsers(
      [row.requestedByUserId],
      {
        type,
        title,
        body,
        path: `/approvals?approvalId=${row.id}`,
        entity: { type: 'approval', id: row.id },
      },
      tx,
    );
  }

  /** What it asked for is not what would happen any more: closed, by nobody. */
  async function closeStale(row: Approval, at: Date): Promise<void> {
    await getContext().db.$transaction(async (tx) => {
      const closed = await tx.approval.updateMany({
        where: { id: row.id, status: 'pending' },
        data: { status: 'cancelled', stale: true, decidedAt: at },
      });
      if (closed.count === 0) return;
      await recordActivity(
        'approval.cancelled',
        { type: 'approval', id: row.id },
        null,
        { actionType: row.actionType, stale: true },
        tx,
      );
      await releaseCampaign(tx, row, 'stale');
      await tellRequester(
        row,
        'Please review and submit again',
        `"${row.title}" changed since you sent it for approval, so the request was closed. Check the ${what(row)} and submit it again.`,
        tx,
      );
    });
  }

  return {
    async list({ status, cursor, limit }) {
      const db = getContext().db;
      if (status !== undefined) {
        if (cursor !== undefined && !UUID.test(cursor)) {
          throw new ValidationError('The cursor is invalid.');
        }
        const rows = await db.approval.findMany({
          where: { status, ...(cursor === undefined ? {} : { id: { lt: cursor } }) },
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        const page = rows.slice(0, limit);
        return {
          data: await toViews(page),
          nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
        };
      }

      const match = cursor === undefined ? null : CURSOR.exec(cursor);
      if (cursor !== undefined && match === null) {
        throw new ValidationError('The cursor is invalid.');
      }
      const phase = match?.[1]?.toLowerCase() ?? 'p';
      const after = match?.[2];
      const rows: Approval[] = [];
      if (phase === 'p') {
        rows.push(
          ...(await db.approval.findMany({
            where: { status: 'pending', ...(after === undefined ? {} : { id: { lt: after } }) },
            orderBy: { id: 'desc' },
            take: limit + 1,
          })),
        );
      }
      if (rows.length <= limit) {
        rows.push(
          ...(await db.approval.findMany({
            where: {
              status: { not: 'pending' },
              ...(phase === 'o' && after !== undefined ? { id: { lt: after } } : {}),
            },
            orderBy: { id: 'desc' },
            take: limit + 1 - rows.length,
          })),
        );
      }
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        data: await toViews(page),
        nextCursor:
          rows.length > limit && last !== undefined
            ? `${last.status === 'pending' ? 'p' : 'o'}.${last.id}`
            : null,
      };
    },

    get: view,

    async approve(approvalId, note) {
      const userId = await approver();
      const ctx = getContext();
      const row = await load(approvalId);
      if (row.status !== 'pending') throw notPending(row.status);
      const at = now();
      await refuseIfExpired(row, at);

      const noLongerAllowed = async (error: unknown): Promise<never> => {
        if (!(error instanceof GatewayRefusal)) throw error;
        await logRefusal(row.actionType, error, note, { approvalId: row.id });
        if (isOnHoldConflict(error.error)) throw error.error;
        if (isDraftChanged(error.error)) {
          await closeStale(row, at);
          throw new ConflictError(
            what(row) === 'website'
              ? 'This website changed since it was sent for approval, so the request was closed. Review it and publish it again.'
              : what(row) === 'campaign'
                ? 'This campaign changed since it was sent for approval, so the request was closed. Its draft is open again: review it and submit it again.'
                : `This ${what(row)} changed since it was sent for approval, so the request was closed. Review it and submit it again.`,
            { details: { reason: 'draft_changed', status: 'cancelled' } },
          );
        }
        throw conflict(
          'action_no_longer_allowed',
          'pending',
          error.refusal === 'spend_guardrail'
            ? `${error.error.message} Change the limit first, or reject this with a note.`
            : isChecklistConflict(error.error)
              ? `${error.error.message} Fix it first, or reject this with a note.`
              : 'This action is no longer allowed. Reject it with a note.',
        );
      };
      const checked: Checked = await recheck(row).catch(noLongerAllowed);
      const action = options.actions.get(row.actionType);
      if (action === undefined) throw new NotFoundError();
      const { input, recipients, ad } = checked;

      const jobId = `action-${row.id}`;
      const approved = await ctx.db
        .$transaction(async (tx) => {
          // The one place an approval becomes approved: only from pending, only before expiry.
          const changed = await tx.approval.updateMany({
            where: { id: row.id, status: 'pending', expiresAt: { gt: at } },
            data: {
              status: 'approved',
              decidedByUserId: userId,
              decidedAt: at,
              decisionNote: note ?? null,
              jobId,
            },
          });
          if (changed.count === 0) return false;
          if (ad !== undefined) await holdMonthlyLimit(tx, ad, at);
          await enqueueInTransaction(
            tx,
            action.job,
            action.toJobPayload(input, {
              businessId: ctx.requireBusinessId(),
              correlationId: row.correlationId,
              ...(row.requestedByUserId === null ? {} : { userId: row.requestedByUserId }),
              approvalId: row.id,
            }),
            { jobId },
          );
          await action.inTransaction(tx, input, jobId, { approvalId: row.id });
          await recordActivity(
            'approval.approved',
            { type: 'approval', id: row.id },
            note ?? null,
            { actionType: row.actionType, jobId },
            tx,
          );
          await recordActivity(
            'action.queued',
            { type: 'job', id: jobId },
            null,
            {
              actionType: row.actionType,
              approvalId: row.id,
              selfApproved: false,
              ...recipientMetadata(recipients),
            },
            tx,
          );
          await tellRequester(
            row,
            'Request approved',
            `"${row.title}" was approved.`,
            tx,
            approvedType(row.actionType),
          );
          return true;
        })
        .catch(noLongerAllowed);
      if (!approved) {
        const current = await load(row.id);
        if (current.status === 'pending') {
          await refuseIfExpired(current, now());
        }
        throw notPending(current.status);
      }
      return view(row.id);
    },

    async reject(approvalId, note) {
      const userId = await approver();
      const ctx = getContext();
      const row = await load(approvalId);
      if (row.status !== 'pending') throw notPending(row.status);
      const at = now();
      await refuseIfExpired(row, at);
      const rejected = await ctx.db.$transaction(async (tx) => {
        const changed = await tx.approval.updateMany({
          where: { id: row.id, status: 'pending' },
          data: { status: 'rejected', decidedByUserId: userId, decidedAt: at, decisionNote: note },
        });
        if (changed.count === 0) return false;
        await recordActivity(
          'approval.rejected',
          { type: 'approval', id: row.id },
          note,
          { actionType: row.actionType },
          tx,
        );
        await releaseCampaign(tx, row, 'rejected');
        await tellRequester(row, 'Request rejected', `"${row.title}" was rejected: ${note}`, tx);
        return true;
      });
      if (!rejected) throw notPending((await load(row.id)).status);
      return view(row.id);
    },

    async cancel(approvalId) {
      const userId = decider();
      const ctx = getContext();
      const row = await load(approvalId);
      const role = await roleOf(userId);
      const mayCancel =
        row.requestedByUserId === userId ||
        (role !== undefined && hasPermission(role, 'approvals.decide'));
      if (!mayCancel) {
        throw new ForbiddenError(
          'Only the member who asked, an Owner or an Admin can cancel this.',
          {
            details: { reason: 'role_not_allowed' },
          },
        );
      }
      if (row.status !== 'pending') throw notPending(row.status);
      const at = now();
      const cancelled = await ctx.db.$transaction(async (tx) => {
        const changed = await tx.approval.updateMany({
          where: { id: row.id, status: 'pending' },
          data: { status: 'cancelled', decidedByUserId: userId, decidedAt: at },
        });
        if (changed.count === 0) return false;
        await recordActivity(
          'approval.cancelled',
          { type: 'approval', id: row.id },
          null,
          { actionType: row.actionType },
          tx,
        );
        await releaseCampaign(tx, row, 'cancelled');
        await tellRequester(row, 'Request cancelled', `"${row.title}" was cancelled.`, tx);
        return true;
      });
      if (!cancelled) throw notPending((await load(row.id)).status);
      return view(row.id);
    },
  };
}
