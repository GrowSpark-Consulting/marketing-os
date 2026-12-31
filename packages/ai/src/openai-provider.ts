/**
 * The OpenAI provider (official SDK). We pay with our own OpenAI account: the key is a platform secret
 * read from the environment here and nowhere else (CLAUDE.md rules 6, 9, 20). It is never logged,
 * returned or sent to Sentry; the SDK's own logging is switched off.
 *
 * Every call has a timeout and a small number of SDK retries (connection errors, 408, 409, 429, 5xx).
 * After that, errors are mapped to AiProviderError kinds without their messages (they can quote input).
 */
import OpenAI, { APIConnectionError, APIError, toFile } from 'openai';
import { AiProviderError } from './errors.js';
import { NO_USAGE, type AiProvider, type ProviderUsage } from './provider.js';

export const OPENAI_PROVIDER = 'openai';

/** Quota and billing codes: retrying cannot help until our team acts (pause AI, alert us). */
const ACCOUNT_CODES = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'invalid_api_key',
  'account_deactivated',
]);

/** Maps an SDK error to an AiProviderError. Exported for tests. */
/** What we keep of the provider's error: never its text, which can quote the prompt or a part of the key (Week 10). */
function withoutText(error: Error, code: string | undefined, status: number | undefined): Error {
  const requestId = error instanceof APIError ? error.requestID : undefined;
  const parts = [
    ...(status === undefined ? [] : [`HTTP ${String(status)}`]),
    ...(code === undefined ? [] : [code]),
    ...(typeof requestId === 'string' && SHORT_CODE.test(requestId)
      ? [`request ${requestId}`]
      : []),
  ];
  const kept = new Error(parts.join(', '));
  kept.name = error.constructor.name;
  if (error.stack !== undefined) {
    // Where it happened, without the first lines: they repeat the text.
    kept.stack = [
      `${kept.name}: ${kept.message}`,
      ...error.stack.split('\n').filter((line) => /^\s+at /.test(line)),
    ].join('\n');
  }
  return kept;
}
const SHORT_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

export function mapOpenAiError(error: unknown): unknown {
  if (error instanceof AiProviderError) return error;
  if (error instanceof APIConnectionError) {
    // Includes APIConnectionTimeoutError.
    return new AiProviderError('unavailable', {
      providerCode: 'connection',
      cause: withoutText(error, 'connection', undefined),
    });
  }
  if (!(error instanceof APIError)) return error;
  const rawCode = error.code ?? error.type ?? undefined;
  const code = rawCode !== undefined && SHORT_CODE.test(rawCode) ? rawCode : undefined;
  // `status` is generic on APIError (any after instanceof): read it as a number.
  const rawStatus: unknown = error.status;
  const status = typeof rawStatus === 'number' ? rawStatus : undefined;
  const options = { providerCode: code, status, cause: withoutText(error, code, status) };
  if (code !== undefined && ACCOUNT_CODES.has(code)) return new AiProviderError('account', options);
  if (error.type !== undefined && ACCOUNT_CODES.has(error.type)) {
    return new AiProviderError('account', options);
  }
  if (status === 401 || status === 403) return new AiProviderError('account', options);
  if (status === 404) return new AiProviderError('configuration', options);
  if (status === 429 || status === 408 || status === 409) {
    return new AiProviderError('unavailable', options);
  }
  if (status !== undefined && status >= 500) return new AiProviderError('unavailable', options);
  return new AiProviderError('invalid_request', options);
}

export interface OpenAiProviderOptions {
  /** Default: process.env.OPENAI_API_KEY. Tests pass a fake value and a local base URL. */
  apiKey?: string | undefined;
  baseURL?: string | undefined;
  /** Per-request timeout. Default 60 s (image generation can take a while). */
  timeoutMs?: number;
  /** SDK retries per call. Default 2; the job then retries with backoff. */
  maxRetries?: number;
}

/** True when the platform OpenAI key is set (the value is never returned). */
export function openAiKeyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const key = env['OPENAI_API_KEY'];
  return typeof key === 'string' && key.trim() !== '';
}

function tokens(value: number | undefined | null): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function createOpenAiProvider(options: OpenAiProviderOptions = {}): AiProvider {
  const apiKey = options.apiKey ?? process.env['OPENAI_API_KEY'];
  if (apiKey === undefined || apiKey.trim() === '') {
    throw new AiProviderError('account', { providerCode: 'missing_api_key' });
  }
  const client = new OpenAI({
    apiKey,
    ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
    timeout: options.timeoutMs ?? 60_000,
    maxRetries: options.maxRetries ?? 2,
    logLevel: 'off',
  });

  async function call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw mapOpenAiError(error);
    }
  }

  return {
    name: OPENAI_PROVIDER,

    generateText: (request) =>
      call(async () => {
        const response = await client.responses.create({
          model: request.model,
          input: request.input,
          ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
          ...(request.maxOutputTokens === undefined
            ? {}
            : { max_output_tokens: request.maxOutputTokens }),
          // Structured output: the model must answer JSON matching the schema (strict mode).
          ...(request.jsonSchema === undefined
            ? {}
            : {
                text: {
                  format: {
                    type: 'json_schema' as const,
                    name: request.jsonSchema.name,
                    schema: request.jsonSchema.schema,
                    strict: true,
                  },
                },
              }),
          // Prompts and outputs are not stored at OpenAI for later retrieval.
          store: false,
        });
        const usage: ProviderUsage = {
          ...NO_USAGE,
          inputTokens: tokens(response.usage?.input_tokens),
          cachedInputTokens: tokens(response.usage?.input_tokens_details.cached_tokens),
          outputTokens: tokens(response.usage?.output_tokens),
        };
        return { text: response.output_text, usage };
      }),

    generateImage: (request) =>
      call(async () => {
        const response = await client.images.generate({
          model: request.model,
          prompt: request.prompt,
          n: request.count,
          ...(request.size === undefined ? {} : { size: request.size }),
        });
        const images = (response.data ?? []).flatMap((image) =>
          image.b64_json === undefined ? [] : [image.b64_json],
        );
        const usage: ProviderUsage = {
          ...NO_USAGE,
          inputTokens: tokens(response.usage?.input_tokens),
          outputTokens: tokens(response.usage?.output_tokens),
        };
        return { images, usage };
      }),

    embed: (request) =>
      call(async () => {
        const response = await client.embeddings.create({
          model: request.model,
          input: request.input,
          encoding_format: 'float',
        });
        return {
          vectors: response.data.map((item) => item.embedding),
          usage: { ...NO_USAGE, inputTokens: tokens(response.usage.prompt_tokens) },
        };
      }),

    transcribe: (request) =>
      call(async () => {
        const file = await toFile(request.audio, request.fileName);
        const response = await client.audio.transcriptions.create({
          model: request.model,
          file,
          ...(request.language === undefined ? {} : { language: request.language }),
        });
        const raw = response.usage;
        const usage: ProviderUsage =
          raw === undefined
            ? NO_USAGE
            : raw.type === 'duration'
              ? { ...NO_USAGE, audioSeconds: Math.ceil(raw.seconds) }
              : {
                  ...NO_USAGE,
                  inputTokens: tokens(raw.input_tokens),
                  outputTokens: tokens(raw.output_tokens),
                };
        return { text: response.text, usage };
      }),
  };
}
