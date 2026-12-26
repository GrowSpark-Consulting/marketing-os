/**
 * `pnpm storage:setup`: creates the local buckets (MinIO from infra/docker-compose.yml), makes the
 * public one readable and sets the files-temp lifecycle rules. Local storage only; see
 * src/local-setup.ts. `pnpm infra:up` runs it with `--if-configured --wait`: without STORAGE_ENDPOINT
 * it then skips quietly, and it waits up to 30 seconds for MinIO to start.
 */
import { storageConfigFromEnv } from '../src/config.js';
import { ensureLocalBuckets } from '../src/local-setup.js';

const ifConfigured = process.argv.includes('--if-configured');
const wait = process.argv.includes('--wait');

const config = storageConfigFromEnv(process.env);
if (config === undefined && ifConfigured) {
  process.stdout.write('STORAGE_ENDPOINT is not set: no local buckets to set up.\n');
  process.exit(0);
}
if (config === undefined) {
  process.stderr.write(
    'STORAGE_ENDPOINT is not set. Copy the STORAGE_* lines from .env.example to .env.\n',
  );
  process.exit(1);
}
try {
  await ensureLocalBuckets(config, { waitSeconds: wait ? 30 : 0 });
  process.stdout.write(
    `Buckets ready: ${config.privateBucket} (private), ${config.publicBucket} (public read), ` +
      `${config.tempBucket} (temp, lifecycle: exports 1 day, imports and import-reports 7 days).\n`,
  );
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Storage set-up failed.'}\n`);
  process.exit(1);
}
