import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { REDACTED, createLogger, isSecretKey, redactSecrets, scrubSecretValues } from './logger.js';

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

describe('scrubSecretValues (token shapes in free text, D13)', () => {
  const masterKeyEntry = `v1:${Buffer.alloc(32, 7).toString('base64')}`;
  it.each([
    ['Meta token', `Meta said: invalid token ${META_TOKEN}.`],
    ['OpenAI key', `using ${OPENAI_KEY} now`],
    ['OpenAI service-account key', 'sk-svcacct-ABCDEFGHIJKLMNOPQRSTUV_wxyz-0123'],
    ['Clerk secret key', 'sk_live_abcdefghijklmnop1234'],
    ['Resend API key', 're_AbCdEfGhIjKlMnOpQrStUvWx_12'], // gitleaks:allow (fake test value)
    ['Google access token', 'ya29.a0AfB_byC7xQ2mN9pL4kR8sT1vW6yZ'],
    ['Google refresh token', 'refresh=1//0gAbCdEfGhIjKlMnOpQrStUvWxYz'],
    ['LinkedIn token', `AQ${'Vx3_k-9'.repeat(12)}`],
    ['bearer token', 'Authorization: Bearer abc.def.ghi-123456'],
    ['URL query token', 'https://graph.facebook.com/me?fields=id&access_token=plainvalue123'],
    ['Meta app secret proof', 'https://graph.facebook.com/v27.0/me?appsecret_proof=plainvalue123'],
    [
      'Meta debug_token input',
      'https://graph.facebook.com/v27.0/debug_token?input_token=plainvalue123',
    ],
    ['Meta signed request', 'https://api.example.com/cb?signed_request=plainvalue123.payload'],
    ['vault master key entry', `VAULT_MASTER_KEYS=${masterKeyEntry}`],
  ])('removes a %s', (_what, text) => {
    const scrubbed = scrubSecretValues(text);
    expect(scrubbed).toContain(REDACTED);
    for (const secret of [
      META_TOKEN,
      OPENAI_KEY,
      'plainvalue123',
      'abc.def.ghi-123456',
      masterKeyEntry,
    ]) {
      expect(scrubbed).not.toContain(secret);
    }
  });

  it.each([
    [
      'Failing row contains (01a2, Asha Rao, asha@example.com (home), null).',
      'Failing row contains [Redacted]',
    ],
    [
      'refused: Failing row contains (Asha\nRao, +919840012345).\n    at Parser.parse (parser.js:1)',
      'refused: Failing row contains [Redacted]\n    at Parser.parse (parser.js:1)',
    ],
    [
      'Invalid `prisma.contact.create()` invocation:\n\n{\n  data: {\n    name: "Asha",\n    source: "x",\n            ~~~\n  }\n}\n\nInvalid value for argument `source`.',
      'Invalid `prisma.contact.create()` invocation:\n\n[Redacted]\n\nInvalid value for argument `source`.',
    ],
    [
      'Key (business_id, phone)=(01a2, +919840012345) already exists.',
      'Key (business_id, phone)=[Redacted] already exists.',
    ],
    [
      'invalid input syntax for type integer: "+919840012345"',
      'invalid input syntax for type integer: [Redacted]',
    ],
  ])('takes out what a database error quotes: %s', (text, expected) => {
    expect(scrubSecretValues(text)).toBe(expected);
  });

  it('leaves ordinary text, IDs and URLs alone', () => {
    for (const text of [
      'Business 01980000-0000-7000-8000-00000000000a created',
      'request completed in 12ms',
      'GET /api/v1/businesses?cursor=0198&limit=20',
      'EAA is short',
      'sk-short',
      'a task-oriented checklist',
      // Fragments are left alone: the local email sender logs invitation links on purpose.
      'http://localhost:3000/invitations/accept#token=0190.abcdef',
    ]) {
      expect(scrubSecretValues(text)).toBe(text);
    }
  });

  it('applies to log messages, format arguments, string values, error messages and stacks', () => {
    const { logger, output } = memoryLogger();
    logger.info(`token ${META_TOKEN}`);
    logger.info('key %s', OPENAI_KEY);
    logger.info({ note: `copy of ${META_TOKEN}`, nested: { list: [OPENAI_KEY] } }, 'values');
    logger.error({ err: new Error(`provider said ${META_TOKEN}`) }, 'failed');
    logger.child({ context: `child ${OPENAI_KEY}` }).info('child line');
    const text = output();
    expect(text).not.toContain(META_TOKEN);
    expect(text).not.toContain(OPENAI_KEY);
    expect(text).toContain('provider said [Redacted]');
  });
});
