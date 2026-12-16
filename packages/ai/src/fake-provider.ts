/**
 * The fake provider: deterministic answers with realistic usage numbers, for tests and for local runs
 * while there is no OpenAI key. It never makes a network call. createAiProvider refuses it outside
 * APP_ENV=local and test runs.
 *
 * `failWith` makes the next calls throw (tests of the outage and invalid-key paths).
 */
import { AiProviderError, type AiProviderErrorKind } from './errors.js';
import { NO_USAGE, type AiProvider } from './provider.js';

export const FAKE_PROVIDER = 'fake';

export interface FakeProvider extends AiProvider {
  /** Every request the fake received (tests check what was sent). */
  readonly calls: { kind: 'text' | 'image' | 'embed' | 'transcribe'; model: string }[];
  /** Makes the next `times` calls fail (default: every call until reset). */
  failWith(kind: AiProviderErrorKind, providerCode?: string, times?: number): void;
  reset(): void;
}

function approxTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function createFakeProvider(): FakeProvider {
  const calls: FakeProvider['calls'] = [];
  let failure:
    { kind: AiProviderErrorKind; code: string | undefined; remaining: number } | undefined;

  function record(kind: FakeProvider['calls'][number]['kind'], model: string): void {
    calls.push({ kind, model });
    if (failure !== undefined && failure.remaining > 0) {
      failure.remaining -= 1;
      const { kind: errorKind, code } = failure;
      if (failure.remaining === 0) failure = undefined;
      throw new AiProviderError(errorKind, { providerCode: code });
    }
  }

  return {
    name: FAKE_PROVIDER,
    calls,

    failWith(kind, providerCode, times = Number.POSITIVE_INFINITY) {
      failure = { kind, code: providerCode, remaining: times };
    },

    reset() {
      calls.length = 0;
      failure = undefined;
    },

    generateText(request) {
      record('text', request.model);
      const text = `[fake ${request.model}] ${request.input.slice(0, 60)}`;
      return Promise.resolve({
        text,
        usage: {
          ...NO_USAGE,
          inputTokens: approxTokens((request.instructions ?? '') + request.input),
          outputTokens: approxTokens(text),
        },
      });
    },

    generateImage(request) {
      record('image', request.model);
      // A 1×1 transparent PNG.
      const pixel =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
      return Promise.resolve({
        images: Array.from({ length: request.count }, () => pixel),
        usage: {
          ...NO_USAGE,
          inputTokens: approxTokens(request.prompt),
          outputTokens: 1056 * request.count,
        },
      });
    },

    embed(request) {
      record('embed', request.model);
      return Promise.resolve({
        vectors: request.input.map((text) => [text.length % 7, 0.5, 0.25]),
        usage: { ...NO_USAGE, inputTokens: request.input.reduce((n, t) => n + approxTokens(t), 0) },
      });
    },

    transcribe(request) {
      record('transcribe', request.model);
      return Promise.resolve({
        text: '[fake transcript]',
        usage: {
          ...NO_USAGE,
          audioSeconds: Math.max(1, Math.ceil(request.audio.byteLength / 16_000)),
        },
      });
    },
  };
}
