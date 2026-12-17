/**
 * Staging test data: `pnpm staging:seed -- --confirm staging` (locally: `pnpm staging:seed`).
 * Needs STAGING_TEST_USERS (see docs/staging-runbook.md). Safe to run again.
 */
import { TestDataRefusedError, seedTestData } from '../src/staging/test-data.js';
import { openTestDataRuntime, out } from './test-data-runtime.js';

const runtime = openTestDataRuntime();
try {
  const result = await seedTestData(runtime.deps, runtime.emails);
  out('');
  out(`Business A (all roles):   ${result.businessA}`);
  out(`Business B (other owner): ${result.businessB}`);
  out(`Pending approval in A:    ${result.pendingApprovalId}`);
  out('');
  out('Seat     Email                                    User ID');
  for (const [seat, user] of Object.entries(result.users)) {
    out(`${seat.padEnd(8)} ${user.email.padEnd(40)} ${user.userId}`);
  }
} catch (error) {
  if (error instanceof TestDataRefusedError) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  await runtime.database.close();
}
