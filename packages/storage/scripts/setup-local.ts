/**
 * `pnpm storage:setup`: creates the local buckets (MinIO from infra/docker-compose.yml) and makes the
 * public one readable. Local storage only; see src/local-setup.ts.
 */
import { storageConfigFromEnv } from '../src/config.js';
import { ensureLocalBuckets } from '../src/local-setup.js';

const config = storageConfigFromEnv(process.env);
if (config === undefined) {
  process.stderr.write(
    'STORAGE_ENDPOINT is not set. Copy the STORAGE_* lines from .env.example to .env.\n',
  );
  process.exit(1);
}
try {
  await ensureLocalBuckets(config);
  process.stdout.write(
    `Buckets ready: ${config.privateBucket} (private), ${config.publicBucket} (public read).\n`,
  );
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Storage set-up failed.'}\n`);
  process.exit(1);
}
