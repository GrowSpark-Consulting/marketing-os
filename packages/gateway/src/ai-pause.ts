/**
 * GET and PUT …/ai/pause (V1 plan 9.7; D41): an Owner stops all AI of the business, and starts it again. What stops is
 * decided where AI is used: packages/ai for every task, the gateway for everything the AI asks for.
 */
import { OWNER_PAUSE_SETTING, readKeepsRunning, readOwnerPause, type Ai } from '@marketing-os/ai';
import { hasPermission, type AiPause } from '@marketing-os/contracts';
import { ForbiddenError, getContext, recordActivity } from '@marketing-os/core';
import type { PlatformStore } from '@marketing-os/db';
import { brainChangedJob, enqueueInTransaction } from '@marketing-os/queue';
import { userNames } from './approvals.js';
import { roleOf } from './policy.js';

export interface AiPauseDependencies {
  platform: Pick<PlatformStore, 'getSetting'>;
  ai: Pick<Ai, 'isPaused'>;
}

export async function getAiPause(deps: AiPauseDependencies): Promise<AiPause> {
  const [pause, pausedByPlatform, keepsRunning] = await Promise.all([
    readOwnerPause(),
    deps.ai.isPaused(),
    readKeepsRunning(deps.platform),
  ]);
  const userId = pause?.byUserId ?? null;
  const names = await userNames(userId === null ? [] : [userId]);
  return {
    pausedByOwner:
      pause === null
        ? null
        : {
            since: pause.since,
            by: userId === null ? null : { userId, name: names.get(userId) ?? null },
          },
    pausedByPlatform,
    keepsRunning: keepsRunning.map(({ label }) => label),
  };
}

export async function setAiPause(
  deps: AiPauseDependencies,
  paused: boolean,
  now: Date = new Date(),
): Promise<AiPause> {
  const ctx = getContext();
  const { userId } = ctx;
  const role = ctx.actorType === 'user' ? await roleOf(userId) : undefined;
  if (userId === undefined || role === undefined || !hasPermission(role, 'ai.pause')) {
    throw new ForbiddenError('Only an Owner can pause AI.', {
      details: { reason: 'role_not_allowed' },
    });
  }
  const businessId = ctx.requireBusinessId();
  const entity = { type: 'business', id: businessId };
  await ctx.db.$transaction(async (tx) => {
    if (paused) {
      const value = { since: now.toISOString(), byUserId: userId };
      // Two clicks at once: one row, one entry in the log.
      const { count } = await tx.businessSetting.createMany({
        data: { businessId, key: OWNER_PAUSE_SETTING, value },
        skipDuplicates: true,
      });
      if (count > 0) await recordActivity('ai.paused_by_owner', entity, null, {}, tx);
      return;
    }
    const before = await readOwnerPause(tx);
    const { count } = await tx.businessSetting.deleteMany({ where: { key: OWNER_PAUSE_SETTING } });
    if (count === 0) return;
    await recordActivity('ai.resumed_by_owner', entity, null, { since: before?.since ?? null }, tx);
    // The search memory missed what people changed in the Brain meanwhile.
    await enqueueInTransaction(tx, brainChangedJob, {
      businessId,
      correlationId: ctx.correlationId,
      userId,
    });
  });
  return getAiPause(deps);
}
