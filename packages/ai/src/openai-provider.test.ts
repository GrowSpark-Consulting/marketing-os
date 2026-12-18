import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { APIConnectionTimeoutError, APIError } from 'openai';
import { describe, expect, it } from 'vitest';
import { AiProviderConfigError, createAiProvider } from './create-provider.js';
import { AiProviderError } from './errors.js';
import { FAKE_PROVIDER } from './fake-provider.js';
import { createOpenAiProvider, mapOpenAiError, OPENAI_PROVIDER } from './openai-provider.js';

function apiError(status: number, body: Record<string, unknown>): APIError {
  return APIError.generate(
    status,
    { error: body },
    'provider message with user text',
    new Headers(),
  );
}

function kindOf(error: unknown): string | undefined {
  return error instanceof AiProviderError ? error.kind : undefined;
}

describe('OpenAI error mapping', () => {
  it('maps rate limits, timeouts and server errors to unavailable (retry later)', () => {
    expect(kindOf(mapOpenAiError(apiError(429, { code: 'rate_limit_exceeded' })))).toBe(
      'unavailable',
    );
    expect(kindOf(mapOpenAiError(apiError(503, {})))).toBe('unavailable');
    expect(kindOf(mapOpenAiError(new APIConnectionTimeoutError()))).toBe('unavailable');
  });

  it('maps an invalid key, missing credit and spend limits to account (pause AI, alert us)', () => {
    expect(kindOf(mapOpenAiError(apiError(401, { code: 'invalid_api_key' })))).toBe('account');
    expect(kindOf(mapOpenAiError(apiError(429, { type: 'insufficient_quota' })))).toBe('account');
    expect(kindOf(mapOpenAiError(apiError(429, { code: 'project_spend_limit_exceeded' })))).toBe(
      'account',
    );
    expect(kindOf(mapOpenAiError(apiError(403, {})))).toBe('account');
  });

  it('maps an unknown model to configuration and a refused request to invalid_request', () => {
    expect(kindOf(mapOpenAiError(apiError(404, { code: 'model_not_found' })))).toBe(
      'configuration',
    );
    expect(kindOf(mapOpenAiError(apiError(400, { code: 'invalid_value' })))).toBe(
      'invalid_request',
    );
  });

  it('never keeps the provider message (it can quote the prompt)', () => {
    const mapped = mapOpenAiError(apiError(400, { code: 'invalid_value' }));
    expect(mapped).toBeInstanceOf(AiProviderError);
    expect((mapped as Error).message).not.toContain('user text');
  });
});

describe('provider choice', () => {
  it('uses OpenAI when our key is set', () => {
    const env = { OPENAI_API_KEY: 'sk-test-0123456789abcdefghijkl' };
    expect(createAiProvider('production', env).name).toBe(OPENAI_PROVIDER);
  });

  it('uses the fake provider without a key on local and staging, never in production', () => {
    expect(createAiProvider('local', {}).name).toBe(FAKE_PROVIDER);
    expect(createAiProvider('staging', {}).name).toBe(FAKE_PROVIDER);
    expect(() => createAiProvider('production', { OPENAI_API_KEY: '' })).toThrow(
      AiProviderConfigError,
    );
  });
});

describe('structured output (day 9)', () => {
  async function capture(run: (baseURL: string) => Promise<unknown>) {
    const bodies: unknown[] = [];
    const server = createServer((req: IncomingMessage, res) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')));
      req.on('end', () => {
        bodies.push(JSON.parse(raw));
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            id: 'resp_1',
            object: 'response',
            created_at: 0,
            status: 'completed',
            model: 'gpt-test',
            output: [
              {
                type: 'message',
                id: 'msg_1',
                status: 'completed',
                role: 'assistant',
                content: [{ type: 'output_text', text: '{"value":"ok"}', annotations: [] }],
              },
            ],
            usage: {
              input_tokens: 10,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 5,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 15,
            },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const result = await run(`http://127.0.0.1:${String(port)}/v1`);
      return { result, bodies };
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  }

  it('sends the JSON Schema as text.format with strict mode, and returns the text', async () => {
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: ['value'],
      properties: { value: { type: ['string', 'null'] } },
    };
    const { result, bodies } = await capture((baseURL) =>
      createOpenAiProvider({ apiKey: 'local', baseURL, maxRetries: 0 }).generateText({
        model: 'gpt-test',
        input: 'facts',
        jsonSchema: { name: 'brain_field_value', schema },
      }),
    );
    expect(bodies[0]).toMatchObject({
      model: 'gpt-test',
      input: 'facts',
      store: false,
      text: { format: { type: 'json_schema', name: 'brain_field_value', schema, strict: true } },
    });
    expect(result).toMatchObject({ text: '{"value":"ok"}', usage: { inputTokens: 10 } });
  });

  it('sends no text.format for a plain text request', async () => {
    const { bodies } = await capture((baseURL) =>
      createOpenAiProvider({ apiKey: 'local', baseURL, maxRetries: 0 }).generateText({
        model: 'gpt-test',
        input: 'hello',
      }),
    );
    expect(bodies[0]).not.toHaveProperty('text');
  });
});
