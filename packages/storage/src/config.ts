/**
 * Storage configuration (D20 item 8): platform config from the environment, read only inside
 * packages/storage (CLAUDE.md rules 6, 9). The secret is never logged and never leaves this package.
 *
 * All or none: with STORAGE_ENDPOINT, every other STORAGE_* variable is required, including the
 * three buckets (public, private, temp), which must all differ. STORAGE_SITES_BUCKET (published
 * websites) is optional for now and must differ from them too.
 *
 * Without STORAGE_ENDPOINT the platform runs without object storage (e.g. staging before the R2
 * account exists): file routes answer 503 SERVICE_UNAVAILABLE instead of the app refusing to start.
 */
import { z } from 'zod';

const optional = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional();

const required = (name: string) =>
  z
    .string({ error: `${name} is required with STORAGE_ENDPOINT` })
    .trim()
    .min(1, {
      error: `${name} is required with STORAGE_ENDPOINT`,
    });

/** S3 bucket names: 3–63 lower-case letters, digits, dots and hyphens. */
const bucketName = (name: string) =>
  required(name).regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, { error: `${name}: invalid bucket` });

const storageEnvSchema = z.object({
  STORAGE_ENDPOINT: optional.pipe(z.url({ protocol: /^https?$/ }).optional()),
  STORAGE_REGION: optional,
  STORAGE_ACCESS_KEY_ID: optional,
  STORAGE_SECRET_ACCESS_KEY: optional,
  STORAGE_PUBLIC_BUCKET: optional,
  STORAGE_PRIVATE_BUCKET: optional,
  STORAGE_TEMP_BUCKET: optional,
  STORAGE_SITES_BUCKET: optional,
  STORAGE_PUBLIC_BASE_URL: optional,
});

const configuredSchema = z.object({
  endpoint: z.url({ protocol: /^https?$/ }),
  /** R2: `auto`. MinIO: `us-east-1`. */
  region: required('STORAGE_REGION'),
  accessKeyId: required('STORAGE_ACCESS_KEY_ID'),
  secretAccessKey: required('STORAGE_SECRET_ACCESS_KEY'),
  publicBucket: bucketName('STORAGE_PUBLIC_BUCKET'),
  privateBucket: bucketName('STORAGE_PRIVATE_BUCKET'),
  /** files-temp: contact imports, import error reports, exports; expired by lifecycle rules. */
  tempBucket: bucketName('STORAGE_TEMP_BUCKET'),
  /**
   * sites-published (Week 4 plan day 24): published website snapshots and the host map, read by the renderer with a key
   * of its own that can read this bucket only. Optional: without it, publishing a website answers 503.
   */
  sitesBucket: bucketName('STORAGE_SITES_BUCKET').optional(),
  /** The public media address (D21), without a trailing slash; keys are appended to it. */
  publicBaseUrl: z
    .url({ protocol: /^https?$/, error: 'STORAGE_PUBLIC_BASE_URL must be an http(s) URL' })
    .transform((value) => value.replace(/\/+$/, '')),
});

export type StorageConfig = z.infer<typeof configuredSchema>;

export class StorageConfigError extends Error {
  override readonly name = 'StorageConfigError';
}

/**
 * Reads the STORAGE_* variables. Undefined when STORAGE_ENDPOINT is not set; throws a
 * StorageConfigError naming the variable (never its value) when the set is incomplete or invalid.
 */
export function storageConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): StorageConfig | undefined {
  const raw = storageEnvSchema.safeParse(env);
  if (!raw.success) {
    throw new StorageConfigError(
      `Invalid storage configuration: ${raw.error.issues.map((i) => i.path.join('.')).join(', ')}`,
    );
  }
  if (raw.data.STORAGE_ENDPOINT === undefined) return undefined;
  const parsed = configuredSchema.safeParse({
    endpoint: raw.data.STORAGE_ENDPOINT,
    region: raw.data.STORAGE_REGION,
    accessKeyId: raw.data.STORAGE_ACCESS_KEY_ID,
    secretAccessKey: raw.data.STORAGE_SECRET_ACCESS_KEY,
    publicBucket: raw.data.STORAGE_PUBLIC_BUCKET,
    privateBucket: raw.data.STORAGE_PRIVATE_BUCKET,
    tempBucket: raw.data.STORAGE_TEMP_BUCKET,
    sitesBucket: raw.data.STORAGE_SITES_BUCKET,
    publicBaseUrl: raw.data.STORAGE_PUBLIC_BASE_URL,
  });
  if (!parsed.success) {
    // Messages name variables only; values (the secret) are never included.
    throw new StorageConfigError(
      `Invalid storage configuration: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  const { publicBucket, privateBucket, tempBucket, sitesBucket } = parsed.data;
  if (new Set([publicBucket, privateBucket, tempBucket]).size !== 3) {
    throw new StorageConfigError(
      'STORAGE_PUBLIC_BUCKET, STORAGE_PRIVATE_BUCKET and STORAGE_TEMP_BUCKET must differ',
    );
  }
  if (
    sitesBucket !== undefined &&
    [publicBucket, privateBucket, tempBucket].includes(sitesBucket)
  ) {
    throw new StorageConfigError('STORAGE_SITES_BUCKET must differ from the other buckets');
  }
  return parsed.data;
}
