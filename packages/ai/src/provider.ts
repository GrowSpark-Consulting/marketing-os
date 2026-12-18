/**
 * The provider interface: the only place a model name meets a provider. Modules never see it; they
 * call tasks through createAi (ai.ts). Implementations: OpenAI (openai-provider.ts) and the fake
 * provider for tests and local runs without a key (fake-provider.ts).
 */

export interface ProviderUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Seconds of audio billed by duration (transcription models priced per minute). */
  audioSeconds: number;
}

/**
 * Structured output (day 9): the answer must be JSON matching `schema`, a JSON Schema in the subset
 * OpenAI's strict mode accepts (every property required, `additionalProperties: false`, optional
 * values as `type: [..., 'null']`). The caller still validates the answer with Zod.
 */
export interface JsonOutputSchema {
  /** Letters, digits, `_` and `-`, at most 64 characters. */
  name: string;
  schema: Record<string, unknown>;
}

export interface TextRequest {
  model: string;
  /** System-level instructions (our prompt template). */
  instructions?: string | undefined;
  input: string;
  maxOutputTokens?: number | undefined;
  /** When set, the text is JSON matching this schema (structured output). */
  jsonSchema?: JsonOutputSchema | undefined;
}

export interface TextResult {
  text: string;
  usage: ProviderUsage;
}

export interface ImageRequest {
  model: string;
  prompt: string;
  count: number;
  size?: string | undefined;
}

export interface ImageResult {
  /** Base64-encoded images. */
  images: string[];
  usage: ProviderUsage;
}

export interface EmbedRequest {
  model: string;
  input: string[];
}

export interface EmbedResult {
  vectors: number[][];
  usage: ProviderUsage;
}

export interface TranscribeRequest {
  model: string;
  audio: Uint8Array;
  fileName: string;
  /** ISO-639-1 hint, e.g. ta, hi, en. */
  language?: string | undefined;
}

export interface TranscribeResult {
  text: string;
  usage: ProviderUsage;
}

export interface AiProvider {
  /** Stored in ai_usage.provider; must match ai_model_defaults.provider. */
  readonly name: string;
  generateText(request: TextRequest): Promise<TextResult>;
  generateImage(request: ImageRequest): Promise<ImageResult>;
  embed(request: EmbedRequest): Promise<EmbedResult>;
  transcribe(request: TranscribeRequest): Promise<TranscribeResult>;
}

export const NO_USAGE: ProviderUsage = Object.freeze({
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  audioSeconds: 0,
});
