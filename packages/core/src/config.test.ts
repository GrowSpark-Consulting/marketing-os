import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const vaultKey = randomBytes(32).toString('base64');

const validEnv = {
  NODE_ENV: 'development',
  APP_ENV: 'local',
  API_PORT: '4000',
  LOG_LEVEL: 'info',
  CORS_ORIGINS: 'http://localhost:3000, https://app.example.com',
  DATABASE_URL: 'postgresql://user:pw@localhost:5434/marketing_os',
  REDIS_URL: 'redis://localhost:6380',
  SENTRY_DSN: '',
  VAULT_MASTER_KEYS: `v1:${vaultKey}`,
  VAULT_ACTIVE_KEY_VERSION: 'v1',
};

function configErrorOf(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('parses a valid environment', () => {
    expect(loadConfig(validEnv)).toEqual({
      nodeEnv: 'development',
      appEnv: 'local',
      apiPort: 4000,
      trustProxyHops: 0,
      logLevel: 'info',
      corsOrigins: ['http://localhost:3000', 'https://app.example.com'],
      databaseUrl: 'postgresql://user:pw@localhost:5434/marketing_os',
      redisUrl: 'redis://localhost:6380',
      sentryDsn: undefined,
      webAppUrl: 'http://localhost:3000',
      emailProvider: 'log',
      resend: undefined,
      metaPublishEnabled: false,
      forwarder: { mode: 'off' },
      openAiKeyConfigured: false,
      clerk: { secretKey: undefined, publishableKey: undefined, jwtKey: undefined },
      vaultKeyring: expect.objectContaining({ activeVersion: 'v1', versions: ['v1'] }) as unknown,
    });
  });

  it('publishes to Meta only when META_PUBLISH_ENABLED says "true"', () => {
    const enabled = (value: string) =>
      loadConfig({ ...validEnv, META_PUBLISH_ENABLED: value }).metaPublishEnabled;
    expect(['true', ' TRUE ', 'false', ''].map(enabled)).toEqual([true, true, false, false]);
    // A typo must not decide about money, in either direction.
    expect(configErrorOf({ ...validEnv, META_PUBLISH_ENABLED: 'yes' }).problems).toEqual([
      'META_PUBLISH_ENABLED: Must be "true" or "false"',
    ]);
  });

  it('does not start with a half-configured forwarder, and never repeats a secret', () => {
    const { message, problems } = configErrorOf({
      ...validEnv,
      FORWARDER_MODE: 'spoke',
      FORWARDER_NAME: 'acme',
      FORWARDER_SECRET: 'too-short-hunter2',
    });
    expect(problems).toEqual([
      'FORWARDER_HUB_URL: Must be an https:// address without a path',
      'FORWARDER_SECRET: Required: base64 of 32 random bytes',
    ]);
    expect(message).not.toContain('hunter2');
  });

  it('reads the Clerk keys and the web app URL; empty keys mean "not set"', () => {
    const config = loadConfig({
      ...validEnv,
      WEB_APP_URL: 'https://app.example.com/',
      CLERK_SECRET_KEY: 'sk_test_abc',
      CLERK_PUBLISHABLE_KEY: '',
      CLERK_JWT_KEY: '-----BEGIN PUBLIC KEY-----\\nabc\\n-----END PUBLIC KEY-----',
    });
    expect(config.webAppUrl).toBe('https://app.example.com');
    expect(config.clerk).toEqual({
      secretKey: 'sk_test_abc',
      publishableKey: undefined,
      jwtKey: '-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----',
    });
  });

  it('requires the Clerk secret key outside local, without printing any value', () => {
    const error = configErrorOf({ ...validEnv, APP_ENV: 'staging', CLERK_SECRET_KEY: '' });
    expect(error.problems).toContain(
      'CLERK_SECRET_KEY: Required outside local: the Clerk secret key',
    );
    const withKey = configErrorOf({
      ...validEnv,
      APP_ENV: 'staging',
      CLERK_SECRET_KEY: 'sk_live_x',
    });
    expect(withKey.problems.some((p) => p.startsWith('CLERK_SECRET_KEY'))).toBe(false);
    const leaked = configErrorOf({
      ...validEnv,
      WEB_APP_URL: 'not a url sk_secret_value',
      CLERK_SECRET_KEY: 'sk_secret_value',
    });
    expect(leaked.message).not.toContain('sk_secret_value');
  });

  it.each(['staging', 'production'])(
    'refuses to start on %s with the log-only email sender (it prints invitation links)',
    (appEnv) => {
      const error = configErrorOf({ ...validEnv, APP_ENV: appEnv, CLERK_SECRET_KEY: 'sk_live_x' });
      expect(error.problems).toContain(
        'EMAIL_PROVIDER: The log-only email sender runs only with APP_ENV=local; configure a real email sender (Resend) outside local',
      );
    },
  );

  it('validates OPENAI_API_KEY, requires it in production, and never keeps or prints the value', () => {
    const key = `sk-proj-${'a'.repeat(40)}`;
    const config = loadConfig({ ...validEnv, OPENAI_API_KEY: key });
    expect(config.openAiKeyConfigured).toBe(true);
    expect(JSON.stringify(config)).not.toContain(key);
    expect(loadConfig({ ...validEnv, OPENAI_API_KEY: '' }).openAiKeyConfigured).toBe(false);
    const bad = configErrorOf({ ...validEnv, OPENAI_API_KEY: 'not-a-key-sk_live_value' });
    expect(bad.problems).toEqual(['OPENAI_API_KEY: Must be an OpenAI API key (sk-…)']);
    expect(bad.message).not.toContain('not-a-key');
    const production = configErrorOf({
      ...validEnv,
      APP_ENV: 'production',
      CLERK_SECRET_KEY: 'sk_live_x',
    });
    expect(production.problems).toContain(
      'OPENAI_API_KEY: Required in production: our platform OpenAI API key',
    );
    // Staging may run on the fake provider until our key exists (day 7).
    const staging = configErrorOf({ ...validEnv, APP_ENV: 'staging', CLERK_SECRET_KEY: 'sk_x' });
    expect(staging.problems.some((p) => p.startsWith('OPENAI_API_KEY'))).toBe(false);
  });

  it('outside local requires NODE_ENV=production and https origins and web URL', () => {
    const error = configErrorOf({
      ...validEnv,
      APP_ENV: 'staging',
      CLERK_SECRET_KEY: 'sk_x',
      WEB_APP_URL: 'http://app.example.com',
    });
    expect(error.problems).toEqual(
      expect.arrayContaining([
        'NODE_ENV: Must be "production" outside local',
        'CORS_ORIGINS.0: Must be an https:// origin outside local',
        'WEB_APP_URL: Must be an https:// URL outside local',
      ]),
    );
    expect(error.problems.some((p) => p.startsWith('CORS_ORIGINS.1'))).toBe(false);
    const fine = configErrorOf({
      ...validEnv,
      APP_ENV: 'staging',
      NODE_ENV: 'production',
      CLERK_SECRET_KEY: 'sk_x',
      CORS_ORIGINS: 'https://app.example.com',
      WEB_APP_URL: 'https://app.example.com',
    });
    expect(fine.problems).toEqual([
      'EMAIL_PROVIDER: The log-only email sender runs only with APP_ENV=local; configure a real email sender (Resend) outside local',
    ]);
  });

  it('reads TRUST_PROXY_HOPS (0 to 3)', () => {
    expect(loadConfig({ ...validEnv, TRUST_PROXY_HOPS: '1' }).trustProxyHops).toBe(1);
    expect(configErrorOf({ ...validEnv, TRUST_PROXY_HOPS: '9' }).problems[0]).toMatch(
      /^TRUST_PROXY_HOPS:/,
    );
    expect(configErrorOf({ ...validEnv, TRUST_PROXY_HOPS: 'true' }).problems[0]).toMatch(
      /^TRUST_PROXY_HOPS:/,
    );
  });

  it('configures Resend: key and sender required, the key never printed', () => {
    const key = `re_${'A1b2'.repeat(8)}`;
    const config = loadConfig({
      ...validEnv,
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: key,
      EMAIL_FROM: 'Marketing OS <onboarding@resend.dev>',
    });
    expect(config.resend).toEqual({ apiKey: key, from: 'Marketing OS <onboarding@resend.dev>' });
    expect(
      configErrorOf({ ...validEnv, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: '', EMAIL_FROM: '' })
        .problems,
    ).toEqual([
      'RESEND_API_KEY: Required with EMAIL_PROVIDER=resend',
      'EMAIL_FROM: Required with EMAIL_PROVIDER=resend',
    ]);
    const bad = configErrorOf({
      ...validEnv,
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'not_a_key_re_secret',
      EMAIL_FROM: 'Marketing OS <onboarding@resend.dev>\nBcc: x@y.z',
    });
    expect(bad.problems).toEqual([
      'RESEND_API_KEY: Must be a Resend API key (re_…)',
      'EMAIL_FROM: Must be an email address or "Name <address>"',
    ]);
    expect(bad.message).not.toContain('re_secret');
    // Outside local, Resend satisfies the email rule.
    const staging = configErrorOf({
      ...validEnv,
      APP_ENV: 'staging',
      CLERK_SECRET_KEY: 'sk_x',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: key,
      EMAIL_FROM: 'onboarding@resend.dev',
    });
    expect(staging.problems.some((p) => p.startsWith('EMAIL_'))).toBe(false);
  });

  it('uses the log-only email sender locally by default', () => {
    expect(loadConfig(validEnv).emailProvider).toBe('log');
    expect(configErrorOf({ ...validEnv, EMAIL_PROVIDER: 'smtp' }).problems[0]).toMatch(
      /^EMAIL_PROVIDER:/,
    );
  });

  it('applies defaults for optional values', () => {
    const config = loadConfig({
      CORS_ORIGINS: validEnv.CORS_ORIGINS,
      DATABASE_URL: validEnv.DATABASE_URL,
      REDIS_URL: validEnv.REDIS_URL,
      VAULT_MASTER_KEYS: validEnv.VAULT_MASTER_KEYS,
      VAULT_ACTIVE_KEY_VERSION: validEnv.VAULT_ACTIVE_KEY_VERSION,
    });
    expect(config).toMatchObject({
      nodeEnv: 'development',
      appEnv: 'local',
      apiPort: 4000,
      logLevel: 'info',
    });
  });

  it('returns a frozen object', () => {
    expect(Object.isFrozen(loadConfig(validEnv))).toBe(true);
  });

  it.each([
    'DATABASE_URL',
    'REDIS_URL',
    'CORS_ORIGINS',
    'VAULT_MASTER_KEYS',
    'VAULT_ACTIVE_KEY_VERSION',
  ])('refuses to start without %s', (name) => {
    const error = configErrorOf({ ...validEnv, [name]: undefined });
    expect(error.problems.some((p) => p.startsWith(`${name}:`))).toBe(true);
  });

  it('lists every problem at once', () => {
    const error = configErrorOf({ API_PORT: '99999' });
    const names = error.problems.map((p) => p.split(':')[0]);
    expect(names).toEqual(
      expect.arrayContaining([
        'API_PORT',
        'CORS_ORIGINS',
        'DATABASE_URL',
        'REDIS_URL',
        'VAULT_MASTER_KEYS',
        'VAULT_ACTIVE_KEY_VERSION',
      ]),
    );
  });

  it('never includes values (such as passwords in URLs) in the error message', () => {
    const error = configErrorOf({
      ...validEnv,
      DATABASE_URL: 'mysql://admin:SuperSecret123@db.internal/x',
      REDIS_URL: 'not a url with hunter2',
    });
    expect(error.message).not.toContain('SuperSecret123');
    expect(error.message).not.toContain('hunter2');
    expect(error.message).toContain('DATABASE_URL');
    expect(error.message).toContain('REDIS_URL');
  });

  it('rejects wrong URL schemes and invalid enums', () => {
    expect(() => loadConfig({ ...validEnv, REDIS_URL: 'http://localhost:6380' })).toThrow(
      ConfigError,
    );
    expect(() => loadConfig({ ...validEnv, APP_ENV: 'dev' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...validEnv, CORS_ORIGINS: 'localhost:3000' })).toThrow(ConfigError);
  });

  it('accepts a Sentry DSN when set', () => {
    const dsn = 'https://abc@o1.ingest.sentry.io/1';
    expect(loadConfig({ ...validEnv, SENTRY_DSN: dsn }).sentryDsn).toBe(dsn);
  });

  it('refuses to start with a malformed vault key and never prints it (D13)', () => {
    const short = randomBytes(16).toString('base64');
    const error = configErrorOf({ ...validEnv, VAULT_MASTER_KEYS: `v1:${short}` });
    expect(error.problems).toEqual([
      'VAULT_MASTER_KEYS: version v1 must be standard base64 of exactly 32 bytes (44 characters)',
    ]);
    expect(error.message).not.toContain(short);
  });

  it('never prints the vault key when other variables are wrong', () => {
    const error = configErrorOf({ ...validEnv, API_PORT: 'x' });
    expect(error.message).not.toContain(vaultKey);
    expect(JSON.stringify(loadConfig(validEnv))).not.toContain(vaultKey);
  });
});
