import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const validEnv = {
  NODE_ENV: 'development',
  APP_ENV: 'local',
  API_PORT: '4000',
  LOG_LEVEL: 'info',
  CORS_ORIGINS: 'http://localhost:3000, https://app.example.com',
  DATABASE_URL: 'postgresql://user:pw@localhost:5434/marketing_os',
  REDIS_URL: 'redis://localhost:6380',
  SENTRY_DSN: '',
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
      logLevel: 'info',
      corsOrigins: ['http://localhost:3000', 'https://app.example.com'],
      databaseUrl: 'postgresql://user:pw@localhost:5434/marketing_os',
      redisUrl: 'redis://localhost:6380',
      sentryDsn: undefined,
      webAppUrl: 'http://localhost:3000',
      clerk: { secretKey: undefined, publishableKey: undefined, jwtKey: undefined },
    });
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
    expect(error.problems).toEqual([
      'CLERK_SECRET_KEY: Required outside local: the Clerk secret key',
    ]);
    expect(
      loadConfig({ ...validEnv, APP_ENV: 'staging', CLERK_SECRET_KEY: 'sk_live_x' }).clerk
        .secretKey,
    ).toBe('sk_live_x');
    const leaked = configErrorOf({
      ...validEnv,
      WEB_APP_URL: 'not a url sk_secret_value',
      CLERK_SECRET_KEY: 'sk_secret_value',
    });
    expect(leaked.message).not.toContain('sk_secret_value');
  });

  it('applies defaults for optional values', () => {
    const config = loadConfig({
      CORS_ORIGINS: validEnv.CORS_ORIGINS,
      DATABASE_URL: validEnv.DATABASE_URL,
      REDIS_URL: validEnv.REDIS_URL,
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

  it.each(['DATABASE_URL', 'REDIS_URL', 'CORS_ORIGINS'])('refuses to start without %s', (name) => {
    const error = configErrorOf({ ...validEnv, [name]: undefined });
    expect(error.problems.some((p) => p.startsWith(`${name}:`))).toBe(true);
  });

  it('lists every problem at once', () => {
    const error = configErrorOf({ API_PORT: '99999' });
    const names = error.problems.map((p) => p.split(':')[0]);
    expect(names).toEqual(
      expect.arrayContaining(['API_PORT', 'CORS_ORIGINS', 'DATABASE_URL', 'REDIS_URL']),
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
});
