/**
 * The API's action registry (CLAUDE.md rule 21): the gateway's test actions (day 6) and the actions
 * of the modules built so far (day 9: Write with AI; day 11: contacts.erase; day 15: the registry's
 * reschedule / run now of a task that needs approval). server.ts and the test harness use the same list.
 */
import type { Ai } from '@marketing-os/ai';
import {
  contactEraseAction,
  createActionRegistry,
  scheduledTaskChangeAction,
  testAiGenerationAction,
  testBroadcastAction,
  type ActionRegistry,
} from '@marketing-os/gateway';
import type { Queues } from '@marketing-os/queue';
import { brainWriteFieldAction } from './brain-write.js';

export function apiActionRegistry(deps: {
  ai: Pick<Ai, 'admit'>;
  queues: Queues;
  now: () => Date;
}): ActionRegistry {
  return createActionRegistry([
    testAiGenerationAction(deps.ai),
    testBroadcastAction,
    brainWriteFieldAction(deps),
    contactEraseAction,
    scheduledTaskChangeAction(deps.now),
  ]);
}
