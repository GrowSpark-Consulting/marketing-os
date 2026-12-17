/**
 * Picks the provider for this process: OpenAI when our platform key is set; otherwise the fake
 * provider, but only with APP_ENV=local or staging (tests run as local; staging until our OpenAI key
 * exists, day 7). In production the config already refuses to start without OPENAI_API_KEY
 * (packages/core config.ts); this is the second lock.
 */
import type { Config } from '@marketing-os/core';
import { createFakeProvider } from './fake-provider.js';
import { createOpenAiProvider, openAiKeyConfigured } from './openai-provider.js';
import type { AiProvider } from './provider.js';

export class AiProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiProviderConfigError';
  }
}

export function createAiProvider(
  appEnv: Config['appEnv'],
  env: NodeJS.ProcessEnv = process.env,
): AiProvider {
  if (openAiKeyConfigured(env)) return createOpenAiProvider({ apiKey: env['OPENAI_API_KEY'] });
  if (appEnv === 'local' || appEnv === 'staging') return createFakeProvider();
  throw new AiProviderConfigError(
    'OPENAI_API_KEY is required in production: the fake AI provider runs only on local and staging.',
  );
}
