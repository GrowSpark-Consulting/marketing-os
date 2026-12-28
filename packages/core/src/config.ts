/**
 * Platform configuration from environment variables, validated with Zod at startup.
 * The app refuses to start if a value is missing or invalid (Week 1 plan, day 1).
 *
 * Only platform config lives here (CLAUDE.md rule 6). Business settings, secrets and connected
 * accounts live in the database.
 */
import { z } from 'zod';
import { parseForwarder, type ForwarderConfig } from './forwarder.js';
import { parseVaultKeys, type VaultKeyring } from './vault-keys.js';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

/** An empty string in a .env file means "not set". */
const optionalString = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional();

const port = z.coerce.number<string>().pipe(z.int().min(1).max(65535));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_ENV: z.enum(['local', 'staging', 'production']).default('local'),
    API_PORT: port.default(4000),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    // Proxies in front of the API whose X-Forwarded-For entries are trusted (Express 'trust proxy').
    // 0 = none (local): req.ip is the socket address. Render: 1 (its load balancer), see
    // docs/staging-runbook.md. Too high a number would let a client choose its own IP.
    TRUST_PROXY_HOPS: z.coerce.number<string>().pipe(z.int().min(0).max(3)).default(0),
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
    // Our web app's base URL, used in links we send (invitation emails). Default: Dev B's local app.
    WEB_APP_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3000'),
    // Sign-in provider (D1, Clerk). Our platform app's keys; only packages/core/src/sign-in reads them.
    // Empty locally until the keys are pasted into .env: sign-in routes then answer 503.
    CLERK_SECRET_KEY: optionalString,
    CLERK_PUBLISHABLE_KEY: optionalString,
    // The instance's PEM public key, for networkless token verification (optional).
    CLERK_JWT_KEY: optionalString,
    // Our platform OpenAI key (V1 plan 4.3, 9.8): validated here, but the value is NOT put in the
    // Config object. Only packages/ai reads it from the environment (CLAUDE.md rule 9). Optional
    // locally and on staging (the fake provider answers instead); required in production.
    OPENAI_API_KEY: optionalString.pipe(
      z
        .string()
        .regex(/^sk-[A-Za-z0-9_-]{20,}$/, { error: 'Must be an OpenAI API key (sk-…)' })
        .optional(),
    ),
    // Who sends email (day 5, Resend on day 7). "log" is allowed only with APP_ENV=local, because it
    // writes one-time links (invitation tokens) to the log. Outside local: "resend".
    EMAIL_PROVIDER: z.enum(['log', 'resend']).default('log'),
    // Resend (our platform email account): the API key (a platform secret, entered in the hosting
    // dashboard) and the sender. Without a verified domain the sender must be onboarding@resend.dev.
    RESEND_API_KEY: optionalString.pipe(
      z
        .string()
        .regex(/^re_[A-Za-z0-9_]{20,}$/, { error: 'Must be a Resend API key (re_…)' })
        .optional(),
    ),
    EMAIL_FROM: optionalString.pipe(
      z
        .string()
        .regex(
          /^(?:[^<>\r\n]{1,100} <[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+>|[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)$/,
          {
            error: 'Must be an email address or "Name <address>"',
          },
        )
        .optional(),
    ),
    // Publishing campaigns to Meta (day 19, D29), for the whole platform. A business also needs its
    // feature flag `meta_publish`. Default off: nothing is created on Meta. The worker reads it.
    META_PUBLISH_ENABLED: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(['', 'true', 'false'], { error: 'Must be "true" or "false"' }))
      .default('false')
      .transform((value) => value === 'true'),
    // Vault master keys (D13): parsed and validated by parseVaultKeys below, which never reports a
    // value. Required in every environment, so the API and worker refuse to start without them.
    VAULT_MASTER_KEYS: z.string().optional(),
    VAULT_ACTIVE_KEY_VERSION: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    // Staging and production must have sign-in configured.
    if (env.APP_ENV !== 'local' && env.CLERK_SECRET_KEY === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['CLERK_SECRET_KEY'],
        message: 'Required outside local: the Clerk secret key',
      });
    }
    // Staging may run on the fake AI provider until our OpenAI key exists (day 7); production never.
    if (env.APP_ENV === 'production' && env.OPENAI_API_KEY === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPENAI_API_KEY'],
        message: 'Required in production: our platform OpenAI API key',
      });
    }
    if (env.APP_ENV !== 'local') {
      // Express and libraries switch off development behaviour (e.g. detailed default error pages)
      // only with NODE_ENV=production.
      if (env.NODE_ENV !== 'production') {
        ctx.addIssue({
          code: 'custom',
          path: ['NODE_ENV'],
          message: 'Must be "production" outside local',
        });
      }
      // Only HTTPS browser origins may call a hosted API (they are also Clerk's authorized parties).
      env.CORS_ORIGINS.forEach((origin, index) => {
        if (!origin.startsWith('https://')) {
          ctx.addIssue({
            code: 'custom',
            path: ['CORS_ORIGINS', index],
            message: 'Must be an https:// origin outside local',
          });
        }
      });
      if (!env.WEB_APP_URL.startsWith('https://')) {
        ctx.addIssue({
          code: 'custom',
          path: ['WEB_APP_URL'],
          message: 'Must be an https:// URL outside local',
        });
      }
    }
    // The log-only email sender prints invitation links: never outside a local machine.
    if (env.APP_ENV !== 'local' && env.EMAIL_PROVIDER === 'log') {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_PROVIDER'],
        message:
          'The log-only email sender runs only with APP_ENV=local; configure a real email sender (Resend) outside local',
      });
    }
    if (env.EMAIL_PROVIDER === 'resend') {
      if (env.RESEND_API_KEY === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['RESEND_API_KEY'],
          message: 'Required with EMAIL_PROVIDER=resend',
        });
      }
      if (env.EMAIL_FROM === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['EMAIL_FROM'],
          message: 'Required with EMAIL_PROVIDER=resend',
        });
      }
    }
  });

export type Config = Readonly<{
  nodeEnv: 'development' | 'test' | 'production';
  appEnv: 'local' | 'staging' | 'production';
  apiPort: number;
  /** Proxies whose X-Forwarded-For entries are trusted (Express 'trust proxy'); 0 = none. */
  trustProxyHops: number;
  logLevel: (typeof LOG_LEVELS)[number];
  corsOrigins: readonly string[];
  databaseUrl: string;
  redisUrl: string;
  sentryDsn: string | undefined;
  webAppUrl: string;
  emailProvider: 'log' | 'resend';
  /** Set when emailProvider is "resend". The key is a platform secret: never log or return it. */
  resend: Readonly<{ apiKey: string; from: string }> | undefined;
  /** META_PUBLISH_ENABLED: campaigns may go to Meta (with the business's flag as well). */
  metaPublishEnabled: boolean;
  /** FORWARDER_* (day 22, D23): whether this deployment shares its Meta app with others. Default off. */
  forwarder: ForwarderConfig;
  /** OPENAI_API_KEY is set (the value itself is read only inside packages/ai). */
  openAiKeyConfigured: boolean;
  clerk: Readonly<{
    secretKey: string | undefined;
    publishableKey: string | undefined;
    jwtKey: string | undefined;
  }>;
  /** Vault master keys (D13). Only packages/vault uses them; they never print or serialise. */
  vaultKeyring: VaultKeyring;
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
  const vault = parseVaultKeys(env.VAULT_MASTER_KEYS, env.VAULT_ACTIVE_KEY_VERSION);
  const forwarder = parseForwarder(env);
  // Issue messages never include the input value, so secrets in URLs and keys cannot leak here.
  const problems = [
    ...(result.success
      ? []
      : result.error.issues.map(
          (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
        )),
    ...[vault, forwarder].flatMap((parsed) =>
      parsed.ok ? [] : parsed.problems.map((p) => `${p.variable}: ${p.message}`),
    ),
  ];
  if (!result.success || !vault.ok || !forwarder.ok) throw new ConfigError(problems);
  const e = result.data;
  return Object.freeze({
    nodeEnv: e.NODE_ENV,
    appEnv: e.APP_ENV,
    apiPort: e.API_PORT,
    trustProxyHops: e.TRUST_PROXY_HOPS,
    logLevel: e.LOG_LEVEL,
    corsOrigins: Object.freeze([...e.CORS_ORIGINS]),
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    sentryDsn: e.SENTRY_DSN,
    webAppUrl: e.WEB_APP_URL.replace(/\/+$/, ''),
    emailProvider: e.EMAIL_PROVIDER,
    resend:
      e.EMAIL_PROVIDER === 'resend' && e.RESEND_API_KEY !== undefined && e.EMAIL_FROM !== undefined
        ? Object.freeze({ apiKey: e.RESEND_API_KEY, from: e.EMAIL_FROM })
        : undefined,
    metaPublishEnabled: e.META_PUBLISH_ENABLED,
    forwarder: forwarder.forwarder,
    openAiKeyConfigured: e.OPENAI_API_KEY !== undefined,
    clerk: Object.freeze({
      secretKey: e.CLERK_SECRET_KEY,
      publishableKey: e.CLERK_PUBLISHABLE_KEY,
      // A PEM key pasted on one line uses \n escapes.
      jwtKey: e.CLERK_JWT_KEY?.replace(/\\n/g, '\n'),
    }),
    vaultKeyring: vault.keyring,
  });
}
