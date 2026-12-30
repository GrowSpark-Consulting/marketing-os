/**
 * The Owner's AI switch (V1 plan 9.7; D41): AI stands still for one business until an Owner turns it on again. It has nothing
 * to do with `ai.paused`, the pause of the whole deployment when OpenAI refuses our account.
 *
 * What goes on meanwhile is data (platform setting `ai.owner_pause_keeps_running`): replies a customer waits for. Missing or
 * unreadable → nothing goes on. Read on every call: a switch that works a minute later is no emergency switch.
 */
import { AI_PAUSED_BY_OWNER_REASON } from '@marketing-os/contracts';
import { ConflictError, getContext } from '@marketing-os/core';
import type { PlatformStore, TenantTransaction } from '@marketing-os/db';
import { z } from 'zod';

/** Business setting: { since, byUserId }. The row is there while AI is paused, whatever it holds. */
export const OWNER_PAUSE_SETTING = 'ai.paused_by_owner';
/** Platform setting: [{ label, tasks, actions }]. */
export const OWNER_PAUSE_KEEPS_RUNNING_SETTING = 'ai.owner_pause_keeps_running';

const pauseSchema = z.object({ since: z.iso.datetime(), byUserId: z.uuid() });
const keepsRunningSchema = z.array(
  z.object({ label: z.string(), tasks: z.array(z.string()), actions: z.array(z.string()) }),
);

export interface OwnerPause {
  since: string;
  /** Null when the stored value cannot be read. */
  byUserId: string | null;
}

export async function readOwnerPause(
  db: Pick<TenantTransaction, 'businessSetting'> = getContext().db,
): Promise<OwnerPause | null> {
  const row = await db.businessSetting.findFirst({
    where: { key: OWNER_PAUSE_SETTING },
    select: { value: true, createdAt: true },
  });
  if (row === null) return null;
  const parsed = pauseSchema.safeParse(row.value);
  return parsed.success ? parsed.data : { since: row.createdAt.toISOString(), byUserId: null };
}

export async function readKeepsRunning(platform: Pick<PlatformStore, 'getSetting'>) {
  const parsed = keepsRunningSchema.safeParse(
    await platform.getSetting(OWNER_PAUSE_KEEPS_RUNNING_SETTING),
  );
  return parsed.success ? parsed.data : [];
}

/** True when an Owner paused AI in the current business and this task or action is not one that goes on. */
export async function isStoppedByOwner(
  platform: Pick<PlatformStore, 'getSetting'>,
  what: { task: string } | { action: string },
): Promise<boolean> {
  if ((await readOwnerPause()) === null) return false;
  const list = await readKeepsRunning(platform);
  return !list.some(({ tasks, actions }) =>
    'task' in what ? tasks.includes(what.task) : actions.includes(what.action),
  );
}

/** 409, so a queued job ends at once instead of trying again for hours. */
export const aiPausedByOwnerError = () =>
  new ConflictError('AI is paused for this business. An Owner can switch it on again.', {
    details: { reason: AI_PAUSED_BY_OWNER_REASON },
  });
