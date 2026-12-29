/**
 * `business.erase` (D36): after the grace period, removes a business for good: once more what is outside, then its files
 * in every bucket, its rows, and the business itself, leaving one platform-level record without personal data. Then its
 * Owners are told. It may stop anywhere: a retry, or the hourly pass (overdue.ts), goes on.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { EmailSender } from '@marketing-os/core';
import type { BusinessErasureStore } from '@marketing-os/db/maintenance';
import {
  businessEraseJob,
  deletedEmail,
  ownerEmails,
  readBusinessDeletion,
  type BusinessEraser,
} from '@marketing-os/gateway';
import { defineJob } from '@marketing-os/queue';
import type { BusinessFilesStorage } from '@marketing-os/storage';
import { stopEverything } from './stop.js';

export interface BusinessEraseDependencies {
  erasers: readonly BusinessEraser[];
  store: Pick<BusinessErasureStore, 'claim' | 'eraseRows' | 'finish'>;
  storage: BusinessFilesStorage;
  email: EmailSender;
  now?: () => Date;
  wait?: (ms: number) => Promise<unknown>;
}

export function businessEraseHandler(deps: BusinessEraseDependencies) {
  const now = deps.now ?? (() => new Date());
  const wait = deps.wait ?? sleep;
  return defineJob(businessEraseJob, async ({ payload, willRetry, logger }) => {
    const { businessId } = payload;
    // The database decides, not the job: due, and not cancelled. From here on it cannot be cancelled.
    if (!(await deps.store.claim(businessId, now()))) return { outcome: 'skipped' };
    const deletion = await readBusinessDeletion();
    if (deletion === null) return { outcome: 'skipped' };
    const owners = await ownerEmails();
    try {
      await stopEverything(deps.erasers, true);
    } catch (error) {
      if (willRetry(error)) throw error;
      // What is outside must not keep the data here for ever.
      logger.error({ err: error }, 'a module could not be stopped; its data is deleted anyway');
    }
    const files = await deps.storage.deleteBusinessFiles();
    const rows = await deps.store.eraseRows(businessId);
    if (!(await deps.store.finish(businessId, now()))) return { outcome: 'skipped' };
    logger.info({ files, rows }, 'business deleted');

    // No job can be queued for a business that is gone, so the last email is tried here.
    for (const to of owners) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          await deps.email.send({ to, ...deletedEmail(deletion.name) });
          break;
        } catch (error) {
          if (attempt === 3) {
            logger.error({ err: error }, 'an Owner was not told that the business was deleted');
            break;
          }
          await wait(attempt * 5000);
        }
      }
    }
    return { outcome: 'deleted', files };
  });
}
