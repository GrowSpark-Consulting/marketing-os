/**
 * "Approve plans, not items" (V1 plan 9.7; D40): a monthly content or blog plan is approved once; its items then go out
 * without an approval of their own, as long as they are what was approved.
 *
 * `recordApprovedPlan` runs with the approval (module-actions.ts). `isCoveredByApprovedPlan` is what a module asks right
 * before it publishes or schedules an item.
 */
import { isStoppedByOwner } from '@marketing-os/ai';
import type {
  PlanApproveInput,
  PlanItemChange,
  PlanKind,
  PlanNotCoveredReason,
} from '@marketing-os/contracts';
import { ConflictError, localDay, recordActivity, type ExecutionContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import type { Allowed } from './actions.js';
import { outcomeOf, policyOf, type PolicySource } from './policy-table.js';
import { actorOf, roleOf } from './policy.js';
import { readMaterialChanges } from './settings.js';

export interface PlanRef {
  kind: PlanKind;
  planId: string;
  /** The plan's version now. */
  version: number;
}

export interface PlanItem {
  itemId: string;
  /** When it goes out. */
  publishAt: Date;
  /** Everything that happened to its content since the plan was approved; [] when nothing did. */
  changes: readonly PlanItemChange[];
}

export type PlanCoverage = { covered: true } | { covered: false; reason: PlanNotCoveredReason };

export interface PlanCoverageOptions {
  /** False: only look, e.g. for a screen. The item does not take one of the plan's places. Default true. */
  reserve?: boolean;
  /** The transaction that queues the item, so its place is given back when that fails. */
  tx?: TenantTransaction;
}

/** The table's rule for an item of an approved plan. */
const ITEM_ACTION: Readonly<Record<PlanKind, string>> = {
  social_content: 'social.post.publish_planned',
  blog_topics: 'blog.post.publish_planned',
};

const no = (reason: PlanNotCoveredReason): PlanCoverage => ({ covered: false, reason });
/** A `date` column holds midnight UTC of the day. */
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/** The plan is approved from now on; an older approval of it no longer counts. */
export async function recordApprovedPlan(
  ctx: ExecutionContext,
  tx: TenantTransaction,
  kind: PlanKind,
  plan: PlanApproveInput,
  allowed: Allowed,
): Promise<void> {
  if (ctx.userId === undefined || ctx.actorType !== 'user') {
    throw new Error('Only a person approves a plan.');
  }
  const { planId, version, startsOn, endsOn, maxItems } = plan;
  await tx.approvedPlan.updateMany({
    where: { kind, planId, supersededAt: null },
    data: { supersededAt: new Date() },
  });
  const { count } = await tx.approvedPlan.createMany({
    data: {
      businessId: ctx.requireBusinessId(),
      kind,
      planId,
      version,
      startsOn: new Date(startsOn),
      endsOn: new Date(endsOn),
      maxItems,
      approvalId: allowed.approvalId,
      approvedByUserId: ctx.userId,
    },
    skipDuplicates: true,
  });
  // The unique index: somebody approved it in the same moment.
  if (count === 0) throw new ConflictError('This plan was approved a moment ago.');
  await recordActivity(
    'plan.approved',
    { type: 'plan', id: planId },
    null,
    { kind, version, startsOn, endsOn, maxItems, approvalId: allowed.approvalId },
    tx,
  );
}

export async function isCoveredByApprovedPlan(
  platform: PolicySource,
  ctx: ExecutionContext,
  plan: PlanRef,
  item: PlanItem,
  options: PlanCoverageOptions = {},
): Promise<PlanCoverage> {
  const business = await ctx.db.business.findFirst({
    where: { deletedAt: null },
    select: { timezone: true, autonomyLevel: true },
  });
  if (business === null) return no('plan_not_approved');
  const action = ITEM_ACTION[plan.kind];
  // While an Owner has paused AI, the AI publishes nothing; our own jobs and people go on with what was approved.
  if (ctx.actorType === 'ai' && (await isStoppedByOwner(platform, { action }))) {
    return no('needs_approval');
  }
  const policy = await policyOf(platform, { type: action, needsApproval: true });
  const role = ctx.actorType === 'user' ? await roleOf(ctx.userId) : undefined;
  const actor = actorOf(ctx.actorType, role);
  if (actor === undefined || outcomeOf(policy, business.autonomyLevel, actor) !== 'runs') {
    return no('needs_approval');
  }
  const material = await readMaterialChanges();

  const decide = async (tx: TenantTransaction, reserve: boolean): Promise<PlanCoverage> => {
    const where = { kind: plan.kind, planId: plan.planId, supersededAt: null };
    // Locks the approval, so two items cannot both take the last place, and none takes one of a plan just replaced.
    if (reserve) await tx.approvedPlan.updateMany({ where, data: { updatedAt: new Date() } });
    const approved = await tx.approvedPlan.findFirst({ where });
    if (approved === null) return no('plan_not_approved');
    if (approved.version !== plan.version) return no('plan_changed');
    const day = localDay(item.publishAt, business.timezone);
    if (day < dayOf(approved.startsOn) || day > dayOf(approved.endsOn)) return no('outside_dates');
    if (item.changes.some((change) => material.includes(change))) return no('content_changed');
    const place = { approvedPlanId: approved.id, itemId: item.itemId };
    if ((await tx.approvedPlanItem.count({ where: place })) > 0) return { covered: true };
    const used = await tx.approvedPlanItem.count({ where: { approvedPlanId: approved.id } });
    if (used >= approved.maxItems) return no('too_many_items');
    if (reserve) {
      await tx.approvedPlanItem.create({
        data: { businessId: ctx.requireBusinessId(), ...place },
      });
    }
    return { covered: true };
  };
  const reserve = options.reserve ?? true;
  return options.tx === undefined
    ? ctx.db.$transaction((tx) => decide(tx, reserve))
    : decide(options.tx, reserve);
}
