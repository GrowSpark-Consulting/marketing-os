/**
 * The API's action registry (CLAUDE.md rule 21): the gateway's test actions (day 6) and the actions
 * of the modules built so far (day 9: Write with AI; day 11: contacts.erase; day 15: the registry's
 * reschedule / run now of a task that needs approval; day 19: publish, retry and delete a campaign; day 20: pause, resume, budget and
 * pause all; day 23: publish a website and put a domain live). server.ts and the test harness use the same list.
 */
import type { Ai } from '@marketing-os/ai';
import {
  campaignActions,
  businessDeletionActions,
  contactEraseAction,
  deletionGraceDays,
  createActionRegistry,
  scheduledTaskChangeAction,
  testAiGenerationAction,
  testBroadcastAction,
  moduleActions,
  type ActionModules,
  type ActionRegistry,
  type BusinessLockHook,
  type CampaignDrafts,
  websiteActions,
  type WebsiteModule,
} from '@marketing-os/gateway';
import type { PlatformStore } from '@marketing-os/db';
import type { Queues } from '@marketing-os/queue';
import { siteGenerateAction } from '../modules/website/generation.js';
import { brainWriteFieldAction } from './brain-write.js';

export function apiActionRegistry(deps: {
  ai: Pick<Ai, 'admit'>;
  queues: Queues;
  /** For the checklist of a campaign that is submitted or approved (day 19). */
  campaignDrafts: Pick<CampaignDrafts, 'launchPlan'>;
  /** Developer B's website module (D33). Until it is there, its two actions answer 503. */
  website?: WebsiteModule;
  /** The other modules of Developer B (D40), as they come. An action whose module is missing answers 503. */
  modules?: ActionModules;
  /** Platform settings: how long an Owner can cancel a deletion (week 5, D36). */
  platform: Pick<PlatformStore, 'getSetting'>;
  /** What modules change at once when a business is locked or kept (D38). server.ts lists them. */
  lockHooks?: readonly BusinessLockHook[];
  now: () => Date;
}): ActionRegistry {
  return createActionRegistry([
    testAiGenerationAction(deps.ai),
    testBroadcastAction,
    brainWriteFieldAction(deps),
    contactEraseAction,
    ...businessDeletionActions({
      graceDays: () => deletionGraceDays(deps.platform),
      now: deps.now,
      lockHooks: deps.lockHooks ?? [],
    }),
    scheduledTaskChangeAction(deps.now),
    ...campaignActions({ drafts: deps.campaignDrafts, now: deps.now }),
    ...websiteActions(deps.website),
    siteGenerateAction(deps),
    ...moduleActions(deps.modules),
  ]);
}
