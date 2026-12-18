import type { RequestHandler } from 'msw';
import { accountHandlers } from './accounts';
import { activityHandlers } from './activity';
import { aiHandlers } from './ai';
import { approvalHandlers } from './approvals';
import { brainHandlers } from './brain';
import { contactHandlers } from './contacts';
import { notificationHandlers } from './notifications';
import type { MockGroup } from './config';

/** The handlers of each mock group (one group per contract file in packages/contracts). */
const GROUP_HANDLERS: Record<MockGroup, readonly RequestHandler[]> = {
  accounts: accountHandlers,
  ai: aiHandlers,
  approvals: approvalHandlers,
  notifications: notificationHandlers,
  activity: activityHandlers,
  brain: brainHandlers,
  contacts: contactHandlers,
};

export function handlersFor(groups: readonly MockGroup[]): RequestHandler[] {
  return groups.flatMap((group) => GROUP_HANDLERS[group]);
}
