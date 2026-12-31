/**
 * Local object storage set-up (MinIO in infra/docker-compose.yml; also CI): creates the private,
 * public and temp buckets, lets anyone read the public one, as the public media address does on R2
 * (D21), and sets the files-temp lifecycle rules (TEMP_LIFECYCLE_RULES: exports 1 day, imports and
 * import-reports 7 days). `pnpm infra:up` runs it after the containers start; `pnpm storage:setup`
 * runs it alone; the storage integration tests call it too. Idempotent (the lifecycle set replaces
 * all rules of the temp bucket with the same rules).
 *
 * Only for a storage endpoint on this machine (localhost / 127.0.0.1): staging and production
 * buckets (R2) are created by the instance runbook (infra/new-instance.md, scripts/instance), with the
 * CORS rules in infra/r2-cors.json and the same lifecycle rules.
 *
 * CORS: MinIO applies CORS server-wide from MINIO_API_CORS_ALLOW_ORIGIN (set in docker-compose.yml)
 * and has no per-bucket rules, so nothing is set here.
 */
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketPolicyCommand,
  S3Client,
  type LifecycleRule,
} from '@aws-sdk/client-s3';
import type { StorageConfig } from './config.js';
import { TEMP_LIFECYCLE_RULES } from './keys.js';

export class LocalStorageSetupError extends Error {
  override readonly name = 'LocalStorageSetupError';
}

function isLocal(endpoint: string): boolean {
  const host = new URL(endpoint).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/** The bucket policy that makes every object of the public bucket readable without signing. */
export function publicReadPolicy(bucket: string): string {
  return JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Principal: { AWS: ['*'] },
        Action: ['s3:GetObject'],
        Resource: [`arn:aws:s3:::${bucket}/*`],
      },
    ],
  });
}

/** The files-temp lifecycle rules in S3 form: one per area, filtered by the `{area}/` prefix. */
export function tempLifecycleRules(): LifecycleRule[] {
  return TEMP_LIFECYCLE_RULES.map((rule) => ({
    ID: `expire-${rule.area}-after-${String(rule.expireDays)}d`,
    Status: 'Enabled',
    Filter: { Prefix: `${rule.area}/` },
    Expiration: { Days: rule.expireDays },
  }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function ensureLocalBuckets(
  config: StorageConfig,
  options: { waitSeconds?: number } = {},
): Promise<void> {
  if (!isLocal(config.endpoint)) {
    throw new LocalStorageSetupError(
      'storage:setup only sets up local storage (localhost). Create R2 buckets in Cloudflare.',
    );
  }
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  try {
    // Right after `docker compose up` MinIO may still be starting: retry the first call.
    const deadline = Date.now() + (options.waitSeconds ?? 0) * 1000;
    const buckets = [config.privateBucket, config.publicBucket, config.tempBucket];
    // sites-published (day 24): private; the renderer reads it with a key of its own.
    if (config.sitesBucket !== undefined) buckets.push(config.sitesBucket);
    for (const bucket of buckets) {
      for (;;) {
        try {
          await client.send(new HeadBucketCommand({ Bucket: bucket }));
          break;
        } catch (error) {
          const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
            ?.httpStatusCode;
          if (status === 404) {
            await client.send(new CreateBucketCommand({ Bucket: bucket }));
            break;
          }
          if (Date.now() >= deadline) throw error;
          await sleep(1000);
        }
      }
    }
    await client.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: config.tempBucket,
        LifecycleConfiguration: { Rules: tempLifecycleRules() },
      }),
    );
    await client.send(
      new PutBucketPolicyCommand({
        Bucket: config.publicBucket,
        Policy: publicReadPolicy(config.publicBucket),
      }),
    );
  } finally {
    client.destroy();
  }
}
