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
import { invitationEmailHandler, type InvitationEmailDependencies } from '@marketing-os/queue';
import { aiTestHandler } from './jobs/ai-test.js';

export interface WorkerDependencies extends InvitationEmailDependencies {
  ai: Ai;
}

export function jobDefinitions(deps: WorkerDependencies) {
  return [
    invitationEmailHandler({ email: deps.email, webAppUrl: deps.webAppUrl }),
    aiTestHandler(deps.ai),
    emailAlertHandler({ email: deps.email, webAppUrl: deps.webAppUrl }),
    testBroadcastHandler,
    approvalExpireHandler(),
  ];
}
