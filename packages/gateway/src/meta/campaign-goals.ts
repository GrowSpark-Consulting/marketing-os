/**
 * Which campaign goals a business can choose (Week 3 plan day 17, the plan's "D14"; D26). `leads` is
 * on for everyone. The others are mapped to Meta already (connector-meta GOAL_MAPPING) and wait
 * behind one feature flag each in `feature_flags`; no row means off.
 */
import { CAMPAIGN_GOALS, type CampaignGoal } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';

export const CAMPAIGN_GOAL_FLAGS: Readonly<Record<Exclude<CampaignGoal, 'leads'>, string>> =
  Object.freeze({
    whatsapp_chats: 'ads.goal.whatsapp_chats',
    website_visits: 'ads.goal.website_visits',
    calls: 'ads.goal.calls',
    followers: 'ads.goal.followers',
  });

/** The goals switched on for the current business. */
export async function enabledCampaignGoals(): Promise<ReadonlySet<CampaignGoal>> {
  const rows = await getContext().db.featureFlag.findMany({
    where: { key: { in: Object.values(CAMPAIGN_GOAL_FLAGS) }, enabled: true },
    select: { key: true },
  });
  const on = new Set(rows.map((row) => row.key));
  return new Set(
    CAMPAIGN_GOALS.filter((goal) => goal === 'leads' || on.has(CAMPAIGN_GOAL_FLAGS[goal])),
  );
}
