/**
 * The mock API of Developer A's screens in one list, for `src/mocks/handlers.ts` (docs/api/a-screens.md). Each screen's own
 * handlers are beside it.
 */
import type { RequestHandler } from 'msw';
import { segmentHandlers } from '../contacts/segments/mock';
import { aiControlHandlers } from '../settings/ai/mock';

export const aScreenHandlers: readonly RequestHandler[] = [...aiControlHandlers, ...segmentHandlers];
