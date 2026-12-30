/**
 * How far the AI may go in a business, and its own approval limits (V1 plan 9.7; D39). Contract:
 * packages/contracts/src/shared/approval-policy.ts. Owners and Admins change it; the AI never can: it would be raising its own
 * limits.
 */
import type { Autonomy, AutonomyLimits, UpdateAutonomyRequest } from '@marketing-os/contracts';
import {
  ForbiddenError,
  getContext,
  NotFoundError,
  recordActivity,
  type ActivityValue,
} from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { listPolicies, type PolicySource } from './policy-table.js';
import {
  AD_BUDGET_CHANGE_SETTING,
  APPROVAL_EXPIRY_SETTING,
  APPROVAL_LIMITS_SETTING,
  approvalExpiryHoursSchema,
  AUTOPILOT_LIMITS_SETTING,
  autopilotLimitsSchema,
  MATERIAL_CHANGES_SETTING,
  readApprovalLimits,
  readBudgetChangePercent,
  readMaterialChanges,
  readSetting,
} from './settings.js';

type Stored = Omit<Autonomy, 'policy'>;

async function read(db: Pick<TenantTransaction, 'business' | 'businessSetting'>): Promise<Stored> {
  const business = await db.business.findFirst({
    where: { deletedAt: null },
    select: { autonomyLevel: true },
  });
  if (business === null) throw new NotFoundError();
  const autopilot = await readSetting(AUTOPILOT_LIMITS_SETTING, autopilotLimitsSchema, db);
  return {
    autonomyLevel: business.autonomyLevel,
    limits: {
      ...(await readApprovalLimits(db)),
      budgetChangePercentPerDay: await readBudgetChangePercent(db),
      // A limit of nothing is "off".
      autopilotSpend:
        autopilot?.maxSpend === undefined || autopilot.maxSpend.amountMinor === 0
          ? null
          : autopilot.maxSpend,
      autopilotPeople:
        (autopilot?.maxPeopleReached ?? 0) === 0 ? null : (autopilot?.maxPeopleReached ?? null),
      autopilotLiveChanges: autopilot?.allowLiveChanges ?? false,
    },
    approvalExpiryHours:
      (await readSetting(APPROVAL_EXPIRY_SETTING, approvalExpiryHoursSchema, db)) ?? null,
    materialChanges: await readMaterialChanges(db),
  };
}

export async function getAutonomy(platform: PolicySource): Promise<Autonomy> {
  const [stored, policy] = await Promise.all([read(getContext().db), listPolicies(platform)]);
  return { ...stored, policy };
}

export async function updateAutonomy(
  platform: PolicySource,
  input: UpdateAutonomyRequest,
): Promise<Autonomy> {
  const ctx = getContext();
  if (ctx.actorType !== 'user') {
    throw new ForbiddenError('Only an Owner or an Admin changes this.', {
      details: { reason: 'role_not_allowed' },
    });
  }
  const businessId = ctx.requireBusinessId();
  await ctx.db.$transaction(async (tx) => {
    // Locks the business: two people who change different limits at once both keep their change.
    await tx.business.updateMany({ data: { updatedAt: new Date() } });
    const before = await read(tx);
    const limits: AutonomyLimits = { ...before.limits };
    for (const [name, value] of Object.entries(input.limits ?? {})) {
      if (value !== undefined) Object.assign(limits, { [name]: value });
    }
    if (input.autonomyLevel !== undefined) {
      await tx.business.updateMany({ data: { autonomyLevel: input.autonomyLevel } });
    }
    const save = async (key: string, value: object | number) => {
      await tx.businessSetting.upsert({
        where: { businessId_key: { businessId, key } },
        create: { businessId, key, value },
        update: { value },
      });
    };
    if (input.limits !== undefined) {
      await save(APPROVAL_LIMITS_SETTING, { budgetChangePerDay: limits.budgetChangePerDay });
      await save(AD_BUDGET_CHANGE_SETTING, limits.budgetChangePercentPerDay);
      await save(AUTOPILOT_LIMITS_SETTING, {
        ...(limits.autopilotSpend === null ? {} : { maxSpend: limits.autopilotSpend }),
        ...(limits.autopilotPeople === null ? {} : { maxPeopleReached: limits.autopilotPeople }),
        allowLiveChanges: limits.autopilotLiveChanges,
      });
    }
    if (input.materialChanges !== undefined) {
      await save(MATERIAL_CHANGES_SETTING, input.materialChanges);
    }
    if (input.approvalExpiryHours === null) {
      await tx.businessSetting.deleteMany({ where: { key: APPROVAL_EXPIRY_SETTING } });
    } else if (input.approvalExpiryHours !== undefined) {
      const value = input.approvalExpiryHours;
      await tx.businessSetting.upsert({
        where: { businessId_key: { businessId, key: APPROVAL_EXPIRY_SETTING } },
        create: { businessId, key: APPROVAL_EXPIRY_SETTING, value },
        update: { value },
      });
    }

    const flat = ({ limits: own, ...rest }: Stored) => ({ ...rest, ...own });
    const [from, to] = [flat(before), flat(await read(tx))];
    const changes: Record<string, ActivityValue> = {};
    for (const field of Object.keys(to) as (keyof typeof to)[]) {
      if (JSON.stringify(from[field]) !== JSON.stringify(to[field])) {
        changes[field] = { from: from[field], to: to[field] };
      }
    }
    if (Object.keys(changes).length === 0) return;
    await recordActivity(
      'autonomy.changed',
      { type: 'business', id: businessId },
      null,
      { changes },
      tx,
    );
  });
  return getAutonomy(platform);
}
