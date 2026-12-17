import { signInWithEmailCode } from './support/clerk';
import { SEATS } from './support/env';
import { authFile, requires, seatEmail, test as setup } from './support/fixtures';

/**
 * Signs each configured test seat in once with the Clerk email code and saves the browser state
 * (e2e/.auth/<seat>.json). The test projects depend on this one, so if a seat cannot sign in, the
 * tests that use it do not run. A seat that is not configured is skipped before a browser starts.
 */
for (const seat of SEATS) {
  setup.describe(`seat ${seat}`, () => {
    requires({ kind: 'seat', seat });

    setup(`sign in as ${seat} with the Clerk email code`, async ({ page }) => {
      await signInWithEmailCode(page, seatEmail(seat), `seat "${seat}"`);
      await page.context().storageState({ path: authFile(seat) });
    });
  });
}
