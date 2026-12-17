import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  createEmailSender,
  createLogEmailSender,
  createResendEmailSender,
  EmailConfigError,
  RESEND_API_URL,
} from './email.js';
import { ServiceUnavailableError, ValidationError, type AppError } from './errors.js';
import { createLogger } from './logger.js';

function capture() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _e, cb) {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  return { logger: createLogger({ level: 'info', destination }), text: () => lines.join('') };
}

const message = { to: 'a@example.com', subject: 'Invite', text: 'link #token=SECRET123' };

describe('log-only email sender', () => {
  it('logs the full message locally', async () => {
    const { logger, text } = capture();
    await createLogEmailSender({ logger, appEnv: 'local' }).send(message);
    expect(text()).toContain('SECRET123');
  });

  it.each(['staging', 'production'] as const)(
    'cannot be created on %s, so invitation links never reach those logs',
    (appEnv) => {
      const { logger, text } = capture();
      expect(() => createLogEmailSender({ logger, appEnv })).toThrow(EmailConfigError);
      expect(() => createEmailSender({ provider: 'log', logger, appEnv })).toThrow(
        EmailConfigError,
      );
      expect(text()).toBe('');
    },
  );
});

describe('Resend email sender', () => {
  const apiKey = `re_${'K3y'.repeat(10)}`;
  const from = 'Marketing OS <onboarding@resend.dev>';

  function fakeFetch(respond: () => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFn = ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(respond());
    }) as unknown as typeof fetch;
    return { fetchFn, calls };
  }

  it('posts the message to Resend with our key', async () => {
    const { fetchFn, calls } = fakeFetch(() => Response.json({ id: 'abc' }));
    await createResendEmailSender({ apiKey, from, fetch: fetchFn }).send(message);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(RESEND_API_URL);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${apiKey}`);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      from,
      to: ['a@example.com'],
      subject: 'Invite',
      text: 'link #token=SECRET123',
    });
  });

  it.each([
    [403, 'validation_error'],
    [401, 'missing_api_key'],
    [422, 'missing_required_field'],
  ])(
    'a %i (%s) is final, with no message text, recipient or key in the error',
    async (status, name) => {
      const { fetchFn } = fakeFetch(() =>
        Response.json(
          {
            name,
            message: 'You can only send testing emails to your own email address (a@example.com).',
          },
          { status },
        ),
      );
      const error = await createResendEmailSender({ apiKey, from, fetch: fetchFn })
        .send(message)
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as AppError).status).toBeLessThan(500);
      expect((error as AppError).details).toEqual({ provider: 'resend', status, name });
      const text = JSON.stringify({ e: String(error), d: (error as AppError).details });
      for (const secret of ['SECRET123', 'a@example.com', apiKey])
        expect(text).not.toContain(secret);
    },
  );

  it.each([429, 500, 503])('a %i is temporary (retried)', async (status) => {
    const { fetchFn } = fakeFetch(() => Response.json({ name: 'rate_limit_exceeded' }, { status }));
    await expect(
      createResendEmailSender({ apiKey, from, fetch: fetchFn }).send(message),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('a network error is temporary and carries no request data', async () => {
    const fetchFn = (() =>
      Promise.reject(
        new Error(`failed: Bearer ${apiKey} link #token=SECRET123`),
      )) as unknown as typeof fetch;
    const error = await createResendEmailSender({ apiKey, from, fetch: fetchFn })
      .send(message)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as Error).cause).toBeUndefined();
    expect(String(error)).not.toContain('SECRET123');
  });

  it('is what createEmailSender returns for "resend", on any environment', () => {
    const { logger } = capture();
    expect(() =>
      createEmailSender({
        provider: 'resend',
        logger,
        appEnv: 'production',
        resend: { apiKey, from },
      }),
    ).not.toThrow();
    expect(() => createEmailSender({ provider: 'resend', logger, appEnv: 'staging' })).toThrow(
      EmailConfigError,
    );
  });
});
