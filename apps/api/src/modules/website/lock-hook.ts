/**
 * The website's lock hook (D36; docs/api/business-deletion.md section 3): when the deletion of a business is scheduled its
 * sites leave the host map at once (`site.offline`, which runs while the business is locked); when an Owner cancels, the
 * published sites are written back (`site.hosts`). A domain that another business took meanwhile stays off: its row goes
 * back to not live, and the renderer never shows this business on it again.
 *
 * Inside the locking transaction: only rows and queued jobs, never a call to storage.
 */
import { getContext } from '@marketing-os/core';
import type { BusinessLockHook } from '@marketing-os/gateway';
import { enqueueInTransaction, siteHostsJob, siteOfflineJob } from '@marketing-os/queue';

function base() {
  const ctx = getContext();
  return { businessId: ctx.requireBusinessId(), correlationId: ctx.correlationId };
}

export const websiteLockHook: BusinessLockHook = {
  module: 'website',
  async locked(tx) {
    await enqueueInTransaction(tx, siteOfflineJob, base());
  },
  async unlocked(tx, { lost }) {
    if (lost.length > 0) {
      await tx.siteDomain.updateMany({
        where: { domain: { in: [...lost] } },
        data: { live: 'not_live', liveAt: null, approvalId: null },
      });
    }
    const published = await tx.site.findMany({
      where: { deletedAt: null, liveVersionId: { not: null } },
      select: { id: true },
    });
    for (const site of published) {
      await enqueueInTransaction(tx, siteHostsJob, { ...base(), siteId: site.id });
    }
  },
};
