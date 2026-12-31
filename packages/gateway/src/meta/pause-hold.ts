/**
 * The hold (day 21, D31): "Pause all" and the monthly limit put every campaign they stop on hold, so that
 * nobody, and no AI, starts it again by accident. Not to be mixed up with campaign-hold.ts, which is how a
 * job holds the campaign it works on.
 *
 * - Set in the transaction that pauses (campaign-changes.ts). A hold that is there stays as it is.
 * - Lifted only by an Owner or Admin who resumes the campaign, and only when that worked: the last checks
 *   passed and it runs, or its start is planned again. Until then every other way to start it is refused
 *   with 409 `campaign_on_hold`.
 * - Switching it on in Ads Manager does not lift it: it then runs and is still on hold here.
 * - `start_stopped` (D48): an Owner or Admin paused or cancelled its planned start in Scheduled Tasks. The same
 *   hold, except that they may also start the paused task again there, which lifts it (campaign-schedule.ts).
 *   The API sends it as `pause_all` with its own reason, until Dev B's screens know the new value.
 */
import { hasPermission, type CampaignHold, type CampaignHoldKind } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import type { Campaign } from '@marketing-os/db';
import { roleOf } from '../policy.js';
import { onHold, onHoldError } from './campaign-store.js';
import { limitUse } from './monthly-limit.js';

/** As the database names it: one more than the API sends (`start_stopped`). */
type HoldKind = NonNullable<Campaign['holdKind']>;
type Held = Pick<
  Campaign,
  'holdKind' | 'heldAt' | 'heldByType' | 'heldByUserId' | 'holdReason' | 'status'
>;

/** What lifts it, for the campaign's page. */
const WHY = {
  pause_all: '"Pause all campaigns" stopped it.',
  monthly_limit: 'The ad account reached its monthly spend limit.',
  start_stopped: 'An Owner or Admin stopped its planned start.',
} as const satisfies Record<HoldKind, string>;
const LIFT = {
  pause_all: 'An Owner or Admin has to resume it.',
  monthly_limit:
    'Raise the limit or wait for the new month. Then an Owner or Admin has to resume it.',
  start_stopped: 'An Owner or Admin has to resume it.',
} as const satisfies Record<HoldKind, string>;
const SENT_AS = {
  pause_all: 'pause_all',
  monthly_limit: 'monthly_limit',
  start_stopped: 'pause_all',
} as const satisfies Record<HoldKind, CampaignHoldKind>;

export function holdView(row: Held, names: ReadonlyMap<string, string>): CampaignHold | null {
  if (row.holdKind === null || row.heldAt === null || !onHold(row)) return null;
  return {
    kind: SENT_AS[row.holdKind],
    at: row.heldAt.toISOString(),
    by: {
      type: row.heldByType ?? 'system',
      userId: row.heldByUserId,
      name: row.heldByUserId === null ? null : (names.get(row.heldByUserId) ?? null),
    },
    reason: `${row.holdReason ?? WHY[row.holdKind]} ${LIFT[row.holdKind]}`,
  };
}

export const onHoldConflict = (kind: HoldKind) =>
  onHoldError(`This campaign is on hold. ${WHY[kind]} ${LIFT[kind]}`);

/** While it is on hold nothing goes on, except through `assertMayLift`. */
export function assertNotOnHold(row: Pick<Campaign, 'holdKind' | 'status'>): void {
  if (row.holdKind !== null && onHold(row)) throw onHoldConflict(row.holdKind);
}
/** The AI changes nothing on a campaign on hold, not even through an approval. */
export function assertNotHeldFromAi(
  row: Pick<Campaign, 'holdKind' | 'status'>,
  who: 'user' | 'ai' | 'system' = getContext().actorType,
): void {
  if (who === 'ai') assertNotOnHold(row);
}

/**
 * Who may lift it, and when: an Owner or Admin acting themselves; at the monthly limit only once the ad
 * account is below it again. Nothing for a campaign that is not on hold.
 */
export async function assertMayLift(
  row: Pick<Campaign, 'holdKind' | 'status' | 'adAccountExternalId' | 'currency' | 'timezone'>,
  now: Date,
): Promise<void> {
  if (row.holdKind === null || !onHold(row)) return;
  const ctx = getContext();
  const role = ctx.actorType === 'user' ? await roleOf(ctx.userId) : undefined;
  if (role === undefined || !hasPermission(role, 'approvals.decide')) {
    throw onHoldConflict(row.holdKind);
  }
  if (row.holdKind === 'monthly_limit' && (await limitUse(row, now))?.reached === true) {
    throw onHoldConflict(row.holdKind);
  }
}
