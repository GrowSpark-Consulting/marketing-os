/**
 * Removes staging test data: `pnpm staging:cleanup -- --confirm staging` (locally without the flag).
 * Soft-deletes every "[test] …" business a test user belongs to and cancels its pending invitations.
 */
import { TestDataRefusedError, cleanupTestData } from '../src/staging/test-data.js';
import { openTestDataRuntime, out } from './test-data-runtime.js';

const runtime = openTestDataRuntime();
try {
  const result = await cleanupTestData(runtime.deps, runtime.emails);
  out(`Soft-deleted ${result.deleted.length} test business(es).`);
  for (const business of result.deleted) out(`  ${business.id}  ${business.name}`);
  out('Run pnpm staging:seed for fresh test data.');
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
