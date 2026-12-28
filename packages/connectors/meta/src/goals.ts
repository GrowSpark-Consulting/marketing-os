/**
 * Our campaign goals → Meta's objective, optimisation goal and destination (Week 3 plan day 17, the
 * plan's "D14"; D26). A table in code review, checked against Meta's docs on 27 Dec 2026 (Marketing API
 * v27.0): the "ODAX Objectives" table of the ad set reference (conversion location → optimisation
 * goals), the `destination_type` values there, and the guides for lead ads and click-to-WhatsApp ads.
 *
 * Only `leads` is switched on; the others wait behind a feature flag each (gateway
 * campaign-goals.ts). The gateway's campaign-spec.ts builds the campaign and ad set from it (day 19).
 *
 * | Goal           | Meta's table row (objective / conversion location) | Optimisation goals Meta lists |
 * | -------------- | -------------------------------------------------- | ----------------------------- |
 * | leads          | Leads / Instant Forms                              | LEAD_GENERATION, QUALITY_LEAD |
 * | leads          | Leads / Website                                    | OFFSITE_CONVERSIONS, …        |
 * | whatsapp_chats | Engagement / WhatsApp                              | CONVERSATIONS, LINK_CLICKS    |
 * | website_visits | Traffic / Website                                  | LANDING_PAGE_VIEWS, …         |
 * | calls          | Leads / Calls                                      | QUALITY_CALL                  |
 * | followers      | Engagement / On Page                               | PAGE_LIKES                    |
 */
import type { CampaignGoal, SpecialAdCategory } from '@marketing-os/contracts';

/** Where the ad sends people (step 4 of the wizard chooses it for `leads`). */
export type GoalDestination =
  'instant_form' | 'landing_page' | 'whatsapp' | 'website' | 'phone_call' | 'facebook_page';

export interface MetaGoalSettings {
  objective: 'OUTCOME_LEADS' | 'OUTCOME_ENGAGEMENT' | 'OUTCOME_TRAFFIC';
  optimizationGoal:
    | 'LEAD_GENERATION'
    | 'OFFSITE_CONVERSIONS'
    | 'CONVERSATIONS'
    | 'LANDING_PAGE_VIEWS'
    | 'QUALITY_CALL'
    | 'PAGE_LIKES';
  /**
   * The ad set's `destination_type`. Null where Meta's docs name no value for the row: it is left out,
   * and confirmed live before the goal's flag is switched on.
   */
  destinationType: 'ON_AD' | 'WEBSITE' | 'WHATSAPP' | 'ON_PAGE' | null;
  /** What the ad set's `promoted_object` needs. */
  promotedObject: readonly ('page_id' | 'pixel_id' | 'custom_event_type')[];
}

export const GOAL_MAPPING: Readonly<
  Record<CampaignGoal, Readonly<Partial<Record<GoalDestination, MetaGoalSettings>>>>
> = {
  leads: {
    instant_form: {
      objective: 'OUTCOME_LEADS',
      optimizationGoal: 'LEAD_GENERATION',
      destinationType: 'ON_AD',
      promotedObject: ['page_id'],
    },
    // The conversion event is `LEAD` of the business's Pixel.
    landing_page: {
      objective: 'OUTCOME_LEADS',
      optimizationGoal: 'OFFSITE_CONVERSIONS',
      destinationType: 'WEBSITE',
      promotedObject: ['pixel_id', 'custom_event_type'],
    },
  },
  whatsapp_chats: {
    whatsapp: {
      objective: 'OUTCOME_ENGAGEMENT',
      optimizationGoal: 'CONVERSATIONS',
      destinationType: 'WHATSAPP',
      promotedObject: ['page_id'],
    },
  },
  website_visits: {
    website: {
      objective: 'OUTCOME_TRAFFIC',
      optimizationGoal: 'LANDING_PAGE_VIEWS',
      destinationType: 'WEBSITE',
      promotedObject: [],
    },
  },
  calls: {
    phone_call: {
      objective: 'OUTCOME_LEADS',
      optimizationGoal: 'QUALITY_CALL',
      destinationType: null,
      promotedObject: ['page_id'],
    },
  },
  followers: {
    facebook_page: {
      objective: 'OUTCOME_ENGAGEMENT',
      optimizationGoal: 'PAGE_LIKES',
      destinationType: 'ON_PAGE',
      promotedObject: ['page_id'],
    },
  },
};

/** Our special ad categories → Meta's `special_ad_categories` values. */
export const SPECIAL_AD_CATEGORY_CODES: Readonly<Record<SpecialAdCategory, string>> = {
  none: 'NONE',
  housing: 'HOUSING',
  employment: 'EMPLOYMENT',
  financial_products_services: 'FINANCIAL_PRODUCTS_SERVICES',
  issues_elections_politics: 'ISSUES_ELECTIONS_POLITICS',
};
