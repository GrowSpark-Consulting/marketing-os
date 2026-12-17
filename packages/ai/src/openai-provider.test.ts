import { APIConnectionTimeoutError, APIError } from 'openai';
import { describe, expect, it } from 'vitest';
import { AiProviderConfigError, createAiProvider } from './create-provider.js';
import { AiProviderError } from './errors.js';
import { FAKE_PROVIDER } from './fake-provider.js';
import { mapOpenAiError, OPENAI_PROVIDER } from './openai-provider.js';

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
