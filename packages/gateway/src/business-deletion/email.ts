/** Emails to the Owners about the deletion of their business (D36). Links only; nothing can be done by replying. */
import { getContext, type EmailSender } from '@marketing-os/core';
import { defineJob } from '@marketing-os/queue';
import { readBusinessDeletion } from './actions.js';
import { businessDeletionEmailJob } from './jobs.js';

export async function ownerEmails(): Promise<string[]> {
  const owners = await getContext().db.membership.findMany({
    where: { status: 'active', role: 'owner' },
    select: { user: { select: { email: true } } },
  });
  return [...new Set(owners.map((owner) => owner.user.email))];
}

const dateText = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeStyle: 'short', timeZone }).format(
    date,
  );

/** Sent last of all, when neither the business nor its Owners' memberships are there any more. */
export const deletedEmail = (name: string) => ({
  subject: `${name} was deleted`,
  text:
    `${name} and everything in it was deleted from Marketing OS, as an Owner asked: contacts, messages, campaigns, ` +
    'files and settings. It cannot be brought back.\n\n' +
    'Ads and forms on Facebook belong to your Facebook account and are still there. Your own sign-in still works.\n',
});

export function businessDeletionEmailHandler(deps: { email: EmailSender; webAppUrl: string }) {
  return defineJob(businessDeletionEmailJob, async ({ payload, ctx, logger }) => {
    const business = await ctx.db.business.findFirst({ select: { name: true, timezone: true } });
    const deletion = await readBusinessDeletion();
    // Overtaken: cancelled before "scheduled" went out, or the other way round.
    if (business === null || (payload.about === 'cancelled') !== (deletion === null))
      return { sent: 0 };
    const { name, timezone } = business;
    let message: { subject: string; text: string };
    if (deletion === null) {
      message = {
        subject: `${name} will not be deleted`,
        text:
          `The deletion of ${name} on Marketing OS was cancelled. Your team can use it again.\n\n` +
          'To carry on where you were:\n' +
          `- Connect Facebook again: ${deps.webAppUrl}/b/${payload.businessId}/settings/connections\n` +
          '- Your ads are still paused. Check them, then resume the ones you want.\n',
      };
    } else if (payload.about === 'scheduled') {
      message = {
        subject: `${name} will be deleted on ${dateText(deletion.deletionDueAt, timezone)}`,
        text:
          `An Owner asked to delete ${name} on Marketing OS.\n\n` +
          `- Now: nobody can use it, all ads are being paused and Facebook is being disconnected.\n` +
          `- On ${dateText(deletion.deletionDueAt, timezone)}: all its data is deleted for good.\n\n` +
          `Until then an Owner can cancel: sign in at ${deps.webAppUrl}\n\n` +
          'If you did not expect this, sign in and cancel it, and check who your Owners are.\n',
      };
    } else {
      const running = await ctx.db.campaign.findMany({
        where: { metaState: 'active' },
        select: { name: true, adAccountName: true },
        orderBy: { id: 'asc' },
      });
      if (running.length === 0) return { sent: 0 };
      message = {
        subject: `Please pause your ads of ${name} in Meta Ads Manager`,
        text:
          `We could not pause these campaigns of ${name}, and we no longer have access to your Facebook account. They may ` +
          'still be spending. Please pause them yourself in Meta Ads Manager:\n\n' +
          running.map((c) => `- ${c.name} (ad account ${c.adAccountName})\n`).join(''),
      };
    }
    const to = await ownerEmails();
    for (const address of to) await deps.email.send({ to: address, ...message });
    logger.info({ about: payload.about, recipients: to.length }, 'deletion email sent');
    return { sent: to.length };
  });
}
