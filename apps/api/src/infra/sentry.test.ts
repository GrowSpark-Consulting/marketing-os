import { createTransport, type Event } from '@sentry/node';
import { afterEach, describe, expect, it } from 'vitest';
import { REDACTED } from '@marketing-os/core';
import { initSentry, noopErrorReporter, scrubEvent } from './sentry.js';

const META_TOKEN = 'EAAGm0PX4ZCpsBAKZCZBxyz1234567890';

describe('initSentry', () => {
  it('is a no-op when SENTRY_DSN is not set', () => {
    expect(initSentry({ dsn: undefined, environment: 'local' })).toBe(noopErrorReporter);
  });

  describe('with a DSN (recording transport, nothing leaves the machine)', () => {
    const sent: string[] = [];
    let reporter = noopErrorReporter;

    afterEach(async () => {
      await reporter.close(1000);
    });

    it('reports errors tagged with the request ID and without secrets', async () => {
      reporter = initSentry({
        dsn: 'https://public@o0.ingest.sentry.io/0',
        environment: 'local',
        transport: (options) =>
          createTransport(options, (request) => {
            sent.push(
              typeof request.body === 'string'
                ? request.body
                : Buffer.from(request.body).toString('utf8'),
            );
            return Promise.resolve({ statusCode: 200 });
          }),
      });
      expect(reporter.enabled).toBe(true);

      const error = Object.assign(new Error('provider failed'), { accessToken: META_TOKEN });
      reporter.captureException(error, { requestId: 'req-abc-123' });
      await reporter.close(2000);

      const payload = sent.join('\n');
      expect(payload).toContain('provider failed');
      expect(payload).toContain('req-abc-123');
      expect(payload).not.toContain(META_TOKEN);
    });
  });
});

describe('scrubEvent', () => {
  it('removes request data and user details and redacts secret-looking keys', () => {
    const event: Event = {
      request: {
        url: 'https://api.example.com/api/v1/me',
        headers: { authorization: `Bearer ${META_TOKEN}`, 'user-agent': 'test' },
        cookies: { session: 'abc' },
        data: { password: 'hunter2' },
        query_string: 'token=abc',
      },
      user: { id: 'u1', email: 'owner@example.com', ip_address: '1.2.3.4' },
      extra: { openai: { apiKey: 'sk-proj-123' }, businessId: 'b1' },
      contexts: { meta: { accessToken: META_TOKEN } },
      breadcrumbs: [{ message: 'call', data: { clientSecret: 'shh' } }],
    };

    const scrubbed = scrubEvent(event);
    const text = JSON.stringify(scrubbed);
    expect(text).not.toContain(META_TOKEN);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('owner@example.com');
    expect(text).not.toContain('1.2.3.4');
    expect(text).not.toContain('sk-proj-123');
    expect(text).not.toContain('shh');
    expect(scrubbed.request?.headers).toEqual({ authorization: REDACTED, 'user-agent': 'test' });
    expect(scrubbed.request).not.toHaveProperty('cookies');
    expect(scrubbed.user).toEqual({ id: 'u1' });
    expect(scrubbed.extra).toEqual({ openai: { apiKey: REDACTED }, businessId: 'b1' });
  });

  it('scrubs token-shaped text from exception messages, the message, breadcrumbs and the URL (D13)', () => {
    const event: Event = {
      message: `failed with ${META_TOKEN}`,
      exception: {
        values: [{ type: 'Error', value: `Meta API error: invalid token ${META_TOKEN}` }],
      },
      breadcrumbs: [{ message: `called graph with ${META_TOKEN}` }],
      request: { url: `https://api.example.com/api/v1/x?access_token=${META_TOKEN}` },
      extra: { note: `token ${META_TOKEN}` },
    };
    const scrubbed = scrubEvent(event);
    expect(JSON.stringify(scrubbed)).not.toContain(META_TOKEN);
    expect(scrubbed.exception?.values?.[0]?.value).toBe(
      `Meta API error: invalid token ${REDACTED}`,
    );
  });
});
