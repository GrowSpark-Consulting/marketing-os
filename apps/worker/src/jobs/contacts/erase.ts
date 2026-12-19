/**
 * The erase job (Week 2 plan day 11; CLAUDE.md rule 19; D19): permanently removes one contact whose
 * erase an Owner requested (gateway action `contacts.erase`), with its tags, duplicate flags,
 * consent proof, timeline and the idempotency records that hold its IDs (maintenance store, one
 * transaction). Logs `contact.erased` with counts only: the activity log never holds the contact's
 * personal data. Running it again after success finds nothing and logs nothing.
 */
import { getContext, recordActivity } from '@marketing-os/core';
import { contactEraseJob } from '@marketing-os/gateway';
import type { MaintenanceStore } from '@marketing-os/db/maintenance';
import { defineJob } from '@marketing-os/queue';

export interface ContactEraseDependencies {
  maintenance: Pick<MaintenanceStore, 'eraseContact'>;
}

export function contactEraseHandler(deps: ContactEraseDependencies) {
  return defineJob(contactEraseJob, async ({ payload }) => {
    const counts = await deps.maintenance.eraseContact(
      getContext().requireBusinessId(),
      payload.contactId,
    );
    if (counts === null) return { erased: false };
    await recordActivity('contact.erased', { type: 'contact', id: payload.contactId }, null, {
      ...counts,
    });
    return { erased: true, ...counts };
  });
}
