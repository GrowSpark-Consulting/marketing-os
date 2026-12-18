/**
 * The fake provider: deterministic answers with realistic usage numbers, for tests and for local runs
 * while there is no OpenAI key. It never makes a network call. createAiProvider refuses it outside
 * APP_ENV=local and test runs.
 *
 * `failWith` makes the next calls throw (tests of the outage and invalid-key paths).
 */
import { AiProviderError, type AiProviderErrorKind } from './errors.js';
import { NO_USAGE, type AiProvider, type JsonOutputSchema } from './provider.js';

export const FAKE_PROVIDER = 'fake';

export interface FakeProvider extends AiProvider {
  /** Every request the fake received (tests check what was sent). */
  readonly calls: {
    kind: 'text' | 'image' | 'embed' | 'transcribe';
    model: string;
    /** Text calls: what was sent (tests check prompts keep untrusted text quoted). */
    input?: string;
    instructions?: string;
    /** Structured-output calls: the schema's name. */
    jsonSchemaName?: string;
  }[];
  /**
   * Answers for the next structured-output calls, in order: a value is sent as its JSON, a
   * `{ raw: string }` as that exact text (e.g. not JSON). Without queued answers the fake answers
   * fakeJsonAnswer(schema).
   */
  answerJson(...answers: unknown[]): void;
  /** Makes the next `times` calls fail (default: every call until reset). */
  failWith(kind: AiProviderErrorKind, providerCode?: string, times?: number): void;
  reset(): void;
}

/** A raw (possibly invalid) answer text for answerJson. */
export interface RawFakeAnswer {
  raw: string;
}

function isRawAnswer(value: unknown): value is RawFakeAnswer {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).length === 1 &&
    typeof (value as { raw?: unknown }).raw === 'string'
  );
}

/**
 * The fake's default structured answer: the simplest value of the schema. Objects get every
 * property, arrays are empty, enums take their first value, nullable strings get a short fake text
 * (so Write with AI shows a draft locally) and other nullable values are null.
 */
export function fakeJsonAnswer(schema: unknown, text: string): unknown {
  if (typeof schema !== 'object' || schema === null) return null;
  const node = schema as {
    type?: string | string[];
    enum?: unknown[];
    properties?: Record<string, unknown>;
    anyOf?: unknown[];
  };
  if (Array.isArray(node.enum) && node.enum.length > 0) return node.enum[0];
  if (Array.isArray(node.anyOf)) {
    const first = node.anyOf.find(
      (option) => (option as { type?: unknown } | null)?.type !== 'null',
    );
    return first === undefined ? null : fakeJsonAnswer(first, text);
  }
  const types = Array.isArray(node.type) ? node.type : [node.type];
  if (types.includes('object') && node.properties !== undefined) {
    return Object.fromEntries(
      Object.entries(node.properties).map(([key, value]) => [key, fakeJsonAnswer(value, text)]),
    );
  }
  if (types.includes('string')) return text;
  if (types.includes('null')) return null;
  if (types.includes('array')) return [];
  if (types.includes('boolean')) return false;
  if (types.includes('integer') || types.includes('number')) return 0;
  return null;
}

function approxTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Same size as text-embedding-3-small, so fake vectors fit the brain_chunks column. */
export const FAKE_EMBEDDING_DIMENSIONS = 1536;

/**
 * A deterministic embedding: each lower-cased word adds 1 to a bucket chosen by its hash, then the
 * vector is normalised. Texts sharing words are close (cosine), so search tests are meaningful.
 */
export function fakeEmbedding(text: string): number[] {
  const vector = new Array<number>(FAKE_EMBEDDING_DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const word of words) {
    let hash = 2166136261;
    for (let i = 0; i < word.length; i += 1) {
      hash = Math.imul(hash ^ word.charCodeAt(i), 16777619) >>> 0;
    }
    const index = hash % FAKE_EMBEDDING_DIMENSIONS;
    vector[index] = (vector[index] ?? 0) + 1;
  }
  const norm = Math.hypot(...vector);
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((value) => value / norm);
}

export function createFakeProvider(): FakeProvider {
  const calls: FakeProvider['calls'] = [];
  const jsonAnswers: unknown[] = [];
  let failure:
    { kind: AiProviderErrorKind; code: string | undefined; remaining: number } | undefined;

  function record(
    kind: FakeProvider['calls'][number]['kind'],
    model: string,
    sent: { input?: string; instructions?: string; jsonSchema?: JsonOutputSchema } = {},
  ): void {
    calls.push({
      kind,
      model,
      ...(sent.input === undefined ? {} : { input: sent.input }),
      ...(sent.instructions === undefined ? {} : { instructions: sent.instructions }),
      ...(sent.jsonSchema === undefined ? {} : { jsonSchemaName: sent.jsonSchema.name }),
    });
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

    answerJson(...answers) {
      jsonAnswers.push(...answers);
    },

    reset() {
      calls.length = 0;
      jsonAnswers.length = 0;
      failure = undefined;
    },

    generateText(request) {
      record('text', request.model, {
        input: request.input,
        ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
        ...(request.jsonSchema === undefined ? {} : { jsonSchema: request.jsonSchema }),
      });
      let text = `[fake ${request.model}] ${request.input.slice(0, 60)}`;
      if (request.jsonSchema !== undefined) {
        const answer =
          jsonAnswers.length > 0
            ? jsonAnswers.shift()
            : fakeJsonAnswer(request.jsonSchema.schema, `[fake ${request.model}]`);
        text = isRawAnswer(answer) ? answer.raw : JSON.stringify(answer);
      }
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
        vectors: request.input.map((text) => fakeEmbedding(text)),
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
