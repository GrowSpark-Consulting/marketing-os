/**
 * Week 10: what OpenAI writes in an error can quote the prompt or the key. The text stays out of our logs and of
 * Sentry, also as the `cause` of the error we throw.
 */
import { Writable } from 'node:stream';
import { createLogger, initSentry, InternalError } from '@marketing-os/core';
import { APIConnectionError, APIError } from 'openai';
import { describe, expect, it } from 'vitest';
import { mapOpenAiError } from './openai-provider.js';

// In two parts: Sentry shows the lines of code around an error, and this file is one of them here.
const PROMPT = ['Write to Dr Example', 'about the knee operation'].join(' ');
const KEY = ['sk-proj-Qm3kZ8vT1xN4bR7yW2cF5hJ9', 'pL0sD6gA_Xe-Uo8iVt2MnBq4CzY7RwKa1Ej3H'].join('');
const text = `Invalid value: '${PROMPT}'. Key ${KEY}`;
const errors = {
  refused: APIError.generate(
    400,
    { error: { code: 'invalid_value', message: text, param: PROMPT } },
    text,
    new Headers({ 'x-request-id': 'req_123' }),
  ),
  'bad key': APIError.generate(401, { error: { message: text } }, text, new Headers()),
  'no connection': new APIConnectionError({ message: text, cause: new Error(text) }),
};

describe.each(Object.entries(errors))('an OpenAI error (%s)', (_name, error) => {
  // As ai.ts wraps it for the caller.
  const wrapped = new InternalError(undefined, { cause: mapOpenAiError(error) });

  it('reaches the log without its text', () => {
    let out = '';
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        out += chunk.toString('utf8');
        callback();
      },
    });
    createLogger({ level: 'trace', destination }).error({ err: wrapped }, 'job failed');
    expect(out).toContain('AI provider error');
    expect(out).not.toContain(PROMPT);
    expect(out).not.toContain(KEY.slice(20, 50));
  });

  it('reaches Sentry without its text', async () => {
    const sent: string[] = [];
    const reporter = initSentry({
      dsn: 'https://public@o0.ingest.sentry.io/0',
      environment: 'local',
      transport: () => ({
        send: (envelope) => {
          sent.push(JSON.stringify(envelope));
          return Promise.resolve({ statusCode: 200 });
        },
        flush: () => Promise.resolve(true),
      }),
    });
    reporter.captureException(wrapped, {});
    await reporter.close(1000);
    expect(sent.join('')).toContain('AI provider error');
    expect(sent.join('')).not.toContain(PROMPT);
    expect(sent.join('')).not.toContain(KEY.slice(20, 50));
  });
});
