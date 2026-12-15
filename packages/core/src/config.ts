/**
 * Platform configuration from environment variables, validated with Zod at startup.
 * The app refuses to start if a value is missing or invalid (Week 1 plan, day 1).
 *
 * Only platform config lives here (CLAUDE.md rule 6). Business settings, secrets and connected
 * accounts live in the database.
 */
import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

/** An empty string in a .env file means "not set". */
const optionalString = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional();

const port = z.coerce.number<string>().pipe(z.int().min(1).max(65535));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['local', 'staging', 'production']).default('local'),
  API_PORT: port.default(4000),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  CORS_ORIGINS: z
    .string({ error: 'Required: a comma-separated list of allowed browser origins' })
    .trim()
    .min(1, { error: 'Required: a comma-separated list of allowed browser origins' })
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin !== ''),
    )
    .pipe(z.array(z.url({ protocol: /^https?$/ })).min(1)),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: 'Required: a postgresql:// URL' }),
  REDIS_URL: z.url({ protocol: /^rediss?$/, error: 'Required: a redis:// or rediss:// URL' }),
  SENTRY_DSN: optionalString.pipe(z.url().optional()),
});

export type Config = Readonly<{
  nodeEnv: 'development' | 'test' | 'production';
  appEnv: 'local' | 'staging' | 'production';
  apiPort: number;
  logLevel: (typeof LOG_LEVELS)[number];
  corsOrigins: readonly string[];
  databaseUrl: string;
  redisUrl: string;
  sentryDsn: string | undefined;
}>;

/** Thrown when the environment is invalid. The message names the variables, never their values. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    // Issue messages never include the input value, so secrets in URLs cannot leak here.
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new ConfigError(problems);
  }
  const e = result.data;
  return Object.freeze({
    nodeEnv: e.NODE_ENV,
    appEnv: e.APP_ENV,
    apiPort: e.API_PORT,
    logLevel: e.LOG_LEVEL,
    corsOrigins: Object.freeze([...e.CORS_ORIGINS]),
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    sentryDsn: e.SENTRY_DSN,
  });
}
