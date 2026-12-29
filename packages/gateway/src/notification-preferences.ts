/** Which emails the signed-in member wants from this business (D41). Contract: contracts shared/notifications.ts. */
import type {
  NotificationPreferences,
  UpdateNotificationPreferencesRequest,
} from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { currentMembershipId } from './notifications.js';

type EmailChoice = keyof NotificationPreferences['email'];

/** The alerts a member can choose, and what holds until they do. `vault_changed` is not one of them: it always goes out. */
export const EMAIL_CHOICES = {
  approvals_pending: { choice: 'approvalsPending', byDefault: true },
  something_failed: { choice: 'failures', byDefault: false },
} as const satisfies Record<string, { choice: EmailChoice; byDefault: boolean }>;
type ChosenAlert = keyof typeof EMAIL_CHOICES;
const ALERTS = Object.keys(EMAIL_CHOICES) as ChosenAlert[];

/** Of these members, those who want this email. */
export async function membersWanting(
  db: Pick<TenantTransaction, 'notificationPreference'>,
  alert: ChosenAlert,
  membershipIds: readonly string[],
): Promise<Set<string>> {
  const rows = await db.notificationPreference.findMany({
    where: { alert, membershipId: { in: [...membershipIds] } },
    select: { membershipId: true, enabled: true },
  });
  const chosen = new Map(rows.map((row) => [row.membershipId, row.enabled]));
  return new Set(membershipIds.filter((id) => chosen.get(id) ?? EMAIL_CHOICES[alert].byDefault));
}

export async function getNotificationPreferences(): Promise<NotificationPreferences> {
  const membershipId = await currentMembershipId();
  const { db } = getContext();
  const wants = async (alert: ChosenAlert) =>
    (await membersWanting(db, alert, [membershipId])).has(membershipId);
  return {
    email: {
      approvalsPending: await wants('approvals_pending'),
      failures: await wants('something_failed'),
    },
  };
}

export async function updateNotificationPreferences(
  input: UpdateNotificationPreferencesRequest,
): Promise<NotificationPreferences> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  const membershipId = await currentMembershipId();
  await ctx.db.$transaction(async (tx) => {
    for (const alert of ALERTS) {
      const enabled = input.email[EMAIL_CHOICES[alert].choice];
      if (enabled === undefined) continue;
      await tx.notificationPreference.upsert({
        where: { businessId_membershipId_alert: { businessId, membershipId, alert } },
        create: { businessId, membershipId, alert, enabled },
        update: { enabled },
      });
    }
  });
  return getNotificationPreferences();
}
