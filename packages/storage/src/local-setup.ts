/**
 * Local object storage set-up (MinIO in infra/docker-compose.yml; also CI): creates the private and
 * public buckets and lets anyone read the public one, as the public media address does on R2 (D21).
 * Run with `pnpm storage:setup`; the storage integration tests call it too. Idempotent.
 *
 * Only for a storage endpoint on this machine (localhost / 127.0.0.1): staging and production
 * buckets (R2) are created in the Cloudflare dashboard, with the CORS rules in infra/storage-cors.json.
 *
 * CORS: MinIO applies CORS server-wide from MINIO_API_CORS_ALLOW_ORIGIN (set in docker-compose.yml)
 * and has no per-bucket rules, so nothing is set here.
 */
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { StorageConfig } from './config.js';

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

export async function ensureLocalBuckets(config: StorageConfig): Promise<void> {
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
    for (const bucket of [config.privateBucket, config.publicBucket]) {
      try {
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch {
        await client.send(new CreateBucketCommand({ Bucket: bucket }));
      }
    }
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
