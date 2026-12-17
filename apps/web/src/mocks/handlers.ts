import type { RequestHandler } from 'msw';
import { accountHandlers } from './accounts';
import { aiHandlers } from './ai';
import type { MockGroup } from './config';

/** The handlers of each mock group (one group per contract file in packages/contracts). */
const GROUP_HANDLERS: Record<MockGroup, readonly RequestHandler[]> = {
  accounts: accountHandlers,
  ai: aiHandlers,
};

export function handlersFor(groups: readonly MockGroup[]): RequestHandler[] {
  return groups.flatMap((group) => GROUP_HANDLERS[group]);
}
