/**
 * `form.privacy_cleanup` (Week 4 plan day 28; review F11): a website form submission keeps the visitor's IP address and
 * browser for 90 days, for spam and abuse questions; then this job clears them. The answers stay until the contact is
 * erased. One hidden task per business: each run clears what is old enough and moves itself to the day the oldest one
 * left is due; with none left, it ends. The public form endpoint schedules it again when it stores new ones.
 */
import {
  defineJob,
  FORM_SUBMISSION_PRIVACY_DAYS,
  formPrivacyCleanupJob,
} from '@marketing-os/queue';
import { repeatTask } from './domains.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A little after the oldest is due, so it is old enough when the run comes. */
const MARGIN_MS = 60 * 60 * 1000;

export function formPrivacyCleanupHandler(deps: { now?: () => Date } = {}) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    formPrivacyCleanupJob,
    async ({ payload, ctx }): Promise<{ cleared: number; nextRunAt: string | null }> => {
      const db = ctx.db;
      const at = now();
      const before = new Date(at.getTime() - FORM_SUBMISSION_PRIVACY_DAYS * DAY_MS);
      const cleared = await db.formSubmission.updateMany({
        where: {
          createdAt: { lt: before },
          OR: [{ ip: { not: null } }, { userAgent: { not: null } }],
        },
        data: { ip: null, userAgent: null },
      });
      const oldest = await db.formSubmission.findFirst({
        where: { OR: [{ ip: { not: null } }, { userAgent: { not: null } }] },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      const taskId = payload.scheduledTaskId;
      if (oldest === null || taskId === undefined)
        return { cleared: cleared.count, nextRunAt: null };
      const due = oldest.createdAt.getTime() + FORM_SUBMISSION_PRIVACY_DAYS * DAY_MS + MARGIN_MS;
      const runAt = new Date(Math.max(due, at.getTime() + MARGIN_MS));
      const moved = await db.$transaction((tx) => repeatTask(tx, taskId, runAt));
      return { cleared: cleared.count, nextRunAt: moved ? runAt.toISOString() : null };
    },
  );
}
