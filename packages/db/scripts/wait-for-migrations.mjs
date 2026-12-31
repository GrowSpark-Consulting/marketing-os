/**
 * Waits until every migration of this version is in the database (`prisma migrate status`), 10 minutes at most.
 * The worker's pre-deploy command on Render: the API's pre-deploy runs the migrations, and both deploy at the same
 * time. Needs DIRECT_URL. Changes nothing. Run in packages/db: `node scripts/wait-for-migrations.mjs [seconds]`.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const seconds = Number(process.argv[2] ?? 600);
if (!Number.isFinite(seconds) || seconds < 0) {
  process.stderr.write('Usage: node scripts/wait-for-migrations.mjs [seconds]\n');
  process.exit(2);
}
const prisma = createRequire(import.meta.url).resolve('prisma/build/index.js');
const cwd = fileURLToPath(new URL('..', import.meta.url));
const until = Date.now() + seconds * 1000;

for (;;) {
  // Exit code 0: up to date. 1: some are missing or failed, or the database cannot be reached.
  const { status } = spawnSync(process.execPath, [prisma, 'migrate', 'status'], {
    cwd,
    stdio: 'ignore',
    timeout: 60_000,
  });
  if (status === 0) {
    process.stdout.write('Migrations are up to date.\n');
    process.exit(0);
  }
  if (Date.now() >= until) {
    process.stderr.write(
      'The migrations are still not in the database. Look at the pre-deploy log of the API, then deploy again.\n',
    );
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 5000));
}
