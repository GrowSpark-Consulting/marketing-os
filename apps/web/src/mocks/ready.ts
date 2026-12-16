import { ENABLED_MOCK_GROUPS } from './config';

let started: Promise<void> | undefined;

/**
 * Resolves once the mock Service Worker handles requests, or at once when no mock group is on (and
 * always in a production build or on the server). The API client awaits it before every request,
 * so the first request of a page cannot slip past the mocks.
 */
export function waitForMocks(): Promise<void> {
  if (process.env.NODE_ENV === 'production') return Promise.resolve();
  if (ENABLED_MOCK_GROUPS.length === 0 || typeof window === 'undefined') return Promise.resolve();
  started ??= import('./browser').then(({ startMockWorker }) =>
    startMockWorker(ENABLED_MOCK_GROUPS),
  );
  return started;
}
