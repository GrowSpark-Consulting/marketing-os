/**
 * Every job the worker runs, with its dependencies. A job type without a definition here is never
 * processed (its jobs fail as `unknown_job`), so add the definition with the type.
 */
import type { Ai } from '@marketing-os/ai';
import {
  approvalExpireHandler,
  emailAlertHandler,
  testBroadcastHandler,
} from '@marketing-os/gateway';
import type { BrainMemoryStore } from '@marketing-os/db';
import type { SafeFetcher } from '@marketing-os/core/fetch';
import { invitationEmailHandler, type InvitationEmailDependencies } from '@marketing-os/queue';
import { aiTestHandler } from './jobs/ai-test.js';
import { brainChangedHandler } from './jobs/brain-changed.js';
import { brainDraftHandler } from './jobs/brain/draft.js';
import { brainWebsiteScanHandler } from './jobs/brain/website-scan.js';

export interface WorkerDependencies extends InvitationEmailDependencies {
  ai: Ai;
  /** Search memory of the Business Brain (brain_chunks). */
  brainMemory: BrainMemoryStore;
  /** The safe website reader's fetcher (packages/core/fetch), for the website scan (day 9). */
  fetcher: SafeFetcher;
}

export function jobDefinitions(deps: WorkerDependencies) {
  return [
    invitationEmailHandler({ email: deps.email, webAppUrl: deps.webAppUrl }),
    aiTestHandler(deps.ai),
    emailAlertHandler({ email: deps.email, webAppUrl: deps.webAppUrl }),
    testBroadcastHandler,
    approvalExpireHandler(),
    brainChangedHandler({ ai: deps.ai, brainMemory: deps.brainMemory }),
    brainWebsiteScanHandler({ fetcher: deps.fetcher }),
    brainDraftHandler({ ai: deps.ai }),
  ];
}
