import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { REDACTED, createLogger, isSecretKey, redactSecrets } from './logger.js';

function memoryLogger(level = 'info') {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  const logger = createLogger({ level, base: { service: 'test' }, destination });
  const output = () => lines.join('');
  const records = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, output, records };
}

const OPENAI_KEY = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789';
const META_TOKEN = 'EAAGm0PX4ZCpsBAKZCZBxyz1234567890';

describe('isSecretKey', () => {
  it.each([
    'authorization',
    'Authorization',
    'cookie',
    'set-cookie',
    'password',
    'newPassword',
    'apiKey',
    'OPENAI_API_KEY',
    'accessToken',
    'refresh_token',
    'token',
    'clientSecret',
    'client_secret',
    'secret',
  ])('treats %s as secret', (key) => {
    expect(isSecretKey(key)).toBe(true);
  });

  it.each(['userId', 'businessId', 'email', 'status', 'tokens_used_count', 'keyboard'])(
    'keeps %s',
    (key) => {
      expect(isSecretKey(key)).toBe(false);
    },
  );
});

describe('redactSecrets', () => {
  it('censors secret keys at any depth, including arrays', () => {
    const result = redactSecrets({
      userId: 'u1',
      headers: { Authorization: 'Bearer abc', cookie: 'sid=1' },
      provider: { meta: { accessToken: META_TOKEN, pageId: 'p1' } },
      list: [{ apiKey: OPENAI_KEY }, 'plain'],
    });
    expect(result).toEqual({
      userId: 'u1',
      headers: { Authorization: REDACTED, cookie: REDACTED },
      provider: { meta: { accessToken: REDACTED, pageId: 'p1' } },
      list: [{ apiKey: REDACTED }, 'plain'],
    });
  });

  it('does not modify the original object', () => {
    const input = { password: 'pw' };
    redactSecrets(input);
    expect(input.password).toBe('pw');
  });

  it('handles circular references', () => {
    const input: Record<string, unknown> = { name: 'a' };
    input.self = input;
    expect(redactSecrets(input)).toEqual({ name: 'a', self: '[Circular]' });
  });
});

describe('createLogger', () => {
  it('writes JSON lines with level label, time and base fields', () => {
    const { logger, records } = memoryLogger();
    logger.info({ businessId: 'b1' }, 'hello');
    const [record] = records();
    expect(record).toMatchObject({
      level: 'info',
      service: 'test',
      businessId: 'b1',
      msg: 'hello',
    });
    expect(typeof record?.time).toBe('string');
  });

  it('never writes secrets from log objects', () => {
    const { logger, output } = memoryLogger();
    logger.info(
      {
        authorization: `Bearer ${META_TOKEN}`,
        password: 'hunter2-password',
        openai: { apiKey: OPENAI_KEY },
        nested: { deeper: { client_secret: 'very-secret-value' } },
      },
      'call',
    );
    const text = output();
    expect(text).not.toContain(META_TOKEN);
    expect(text).not.toContain(OPENAI_KEY);
    expect(text).not.toContain('hunter2-password');
    expect(text).not.toContain('very-secret-value');
    expect(text).toContain(REDACTED);
  });

  it('never writes secrets from child-logger bindings', () => {
    const { logger, output } = memoryLogger();
    logger.child({ requestId: 'r1', accessToken: META_TOKEN }).info('child line');
    const text = output();
    expect(text).not.toContain(META_TOKEN);
    expect(text).toContain('r1');
  });

  it('never writes secrets attached to errors', () => {
    const { logger, output, records } = memoryLogger();
    const error = Object.assign(new Error('provider failed'), { token: META_TOKEN });
    logger.error({ err: error }, 'failed');
    expect(output()).not.toContain(META_TOKEN);
    expect(records()[0]).toMatchObject({ err: { message: 'provider failed', type: 'Error' } });
  });

  it('redacts HTTP headers produced by request serializers', () => {
    const { logger, output } = memoryLogger();
    logger.info(
      { req: { headers: { authorization: `Bearer ${META_TOKEN}`, cookie: 'sid=abc123' } } },
      'request',
    );
    const text = output();
    expect(text).not.toContain(META_TOKEN);
    expect(text).not.toContain('sid=abc123');
  });

  it('respects the configured level', () => {
    const { logger, records } = memoryLogger('warn');
    logger.info('hidden');
    logger.warn('shown');
    expect(records().map((r) => r.msg)).toEqual(['shown']);
  });
});
