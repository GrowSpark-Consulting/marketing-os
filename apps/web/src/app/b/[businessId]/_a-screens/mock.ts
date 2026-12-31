/**
 * The mock API of Developer A's screens in one list, for `src/mocks/handlers.ts` (docs/api/a-screens.md). Each screen's own
 * handlers are beside it. The list goes before the others: a scheduled deletion locks every route of the business, and
 * `/contacts/segments` must not be read as a contact.
 */
import type { RequestHandler } from 'msw';
import { segmentHandlers } from '../contacts/segments/mock';
import { aiControlHandlers } from '../settings/ai/mock';
import { businessDeletionHandlers } from '../settings/delete/mock';
import { notificationPreferenceHandlers } from '../settings/notifications/mock';

export const aScreenHandlers: readonly RequestHandler[] = [
  ...businessDeletionHandlers,
  ...aiControlHandlers,
  ...segmentHandlers,
  ...notificationPreferenceHandlers,
];
