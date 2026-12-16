import { setupWorker } from 'msw/browser';
import type { MockGroup } from './config';
import { getMockDb, invitationLink } from './db';
import { handlersFor } from './handlers';

/**
 * Starts the mock Service Worker (public/mockServiceWorker.js) for `groups`. Requests no group
 * handles go to the real API.
 */
export async function startMockWorker(groups: readonly MockGroup[]): Promise<void> {
  const worker = setupWorker(...handlersFor(groups));
  await worker.start({ onUnhandledFrame: 'bypass', quiet: true });

  const db = getMockDb();
  console.info(
    `[mock api] Mocking: ${groups.join(', ')}. Data is kept in this tab's sessionStorage ` +
      `("mos.mock-db"); remove that key and reload to start again.`,
  );
  if (groups.includes('accounts')) {
    const you = db.users.find((user) => user.id === db.currentUserId);
    for (const invitation of db.invitations) {
      if (invitation.email === you?.email && invitation.acceptedAt === null) {
        console.info(
          `[mock email] Invitation for you: ${invitationLink(invitation, window.location.origin)}`,
        );
      }
    }
  }
}
