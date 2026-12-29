/**
 * Facebook, when a business is deleted (D36): every campaign is paused, then the connection goes, with its tokens. The
 * token is what pauses the campaigns, so the disconnect waits for them, for a day at most.
 */
import { getContext } from '@marketing-os/core';
import type { BusinessEraser } from '../business-deletion/eraser.js';
import { pauseForDeletion } from './campaign-changes.js';
import { PROBLEMS } from './campaign-problems.js';
import type { MetaConnections } from './connections.js';

/** A pause job that did not end by now is given again. */
const PAUSE_TAKES_MS = 10 * 60 * 1000;
/** A publish that was stopped may still have a call on its way: longer than any lease on a campaign. */
const CALLS_LAND_MS = 11 * 60 * 1000;

export function metaBusinessEraser(deps: {
  connections: Pick<MetaConnections, 'disconnectBySystem'>;
  now?: () => Date;
}): BusinessEraser {
  const now = deps.now ?? (() => new Date());
  return {
    module: 'meta',
    async stop({ requestedByUserId, force }) {
      const { db } = getContext();
      const connection = await db.connectedAccount.findFirst({
        where: { provider: 'meta', status: { not: 'disconnected' } },
        select: { id: true, secretId: true, reconnectReason: true },
      });
      if (connection === null) return 'done';
      const canPause =
        connection.secretId !== null && connection.reconnectReason !== 'token_expired';
      if (canPause && !force) {
        const running = await db.campaign.findMany({
          where: {
            OR: [
              { status: { in: ['active', 'publishing', 'waiting_for_images'] } },
              { metaState: 'active' },
            ],
          },
          select: { changeKind: true, changeStatus: true, changeRequestedAt: true },
        });
        const underWay = running.filter(
          (row) =>
            row.changeKind === 'pause' &&
            row.changeStatus === 'in_progress' &&
            now().getTime() - (row.changeRequestedAt?.getTime() ?? 0) < PAUSE_TAKES_MS,
        );
        if (running.length > underWay.length) {
          await db.$transaction((tx) => pauseForDeletion(tx, { userId: requestedByUserId, now }));
        }
        if (running.length > 0) return 'wait';
        const justStopped = await db.campaign.count({
          where: {
            problemCode: PROBLEMS.stoppedByPause.code,
            updatedAt: { gt: new Date(now().getTime() - CALLS_LAND_MS) },
          },
        });
        if (justStopped > 0) return 'wait';
      }
      await deps.connections.disconnectBySystem(connection.id, 'business_deletion');
      return 'done';
    },
  };
}
