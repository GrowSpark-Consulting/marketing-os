/**
 * Structured JSON logger (pino) with secret redaction (Week 1 plan, day 1; CLAUDE.md rule 9).
 *
 * Two layers, because pino applies them at different stages:
 * 1. `redactSecrets` runs on every log call's object and on child-logger bindings, at any depth, and
 *    censors any key named `authorization`, `cookie`, `set-cookie`, or ending in `password`, `key`,
 *    `token` or `secret` (case-insensitive).
 * 2. pino `redact` paths censor the HTTP headers that pino-http adds through its req/res serializers,
 *    which run after layer 1.
 *
 * Logs hold metadata only. Never log request bodies, prompts or customer data.
 */
import {
  pino,
  stdSerializers,
  type Bindings,
  type ChildLoggerOptions,
  type DestinationStream,
  type Logger,
} from 'pino';

export type { Logger } from 'pino';

export const REDACTED = '[Redacted]';

const EXACT_SECRET_KEYS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie']);
const SECRET_KEY_SUFFIX = /(password|key|token|secret)$/i;
const MAX_DEPTH = 8;

export function isSecretKey(key: string): boolean {
  return EXACT_SECRET_KEYS.has(key.toLowerCase()) || SECRET_KEY_SUFFIX.test(key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Copies an error with the same prototype (so pino still reports its `type`) and redacts its own
 * properties, e.g. a `token` on a provider error. `message`, `stack` and `cause` are kept.
 */
function redactError(error: Error, depth: number, seen: WeakSet<object>): Error {
  if (seen.has(error)) return error;
  seen.add(error);
  const copy = Object.create(Object.getPrototypeOf(error) as object) as Error;
  for (const key of Object.getOwnPropertyNames(error)) {
    const descriptor = Object.getOwnPropertyDescriptor(error, key);
    if (descriptor === undefined || !('value' in descriptor)) continue;
    const value: unknown = descriptor.value;
    const redacted =
      key === 'message' || key === 'stack'
        ? value
        : isSecretKey(key)
          ? REDACTED
          : redactValue(value, depth + 1, seen);
    Object.defineProperty(copy, key, { ...descriptor, value: redacted });
  }
  return copy;
}

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value instanceof Error) {
    return depth >= MAX_DEPTH ? stdSerializers.err(value) : redactError(value, depth, seen);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    if (depth >= MAX_DEPTH) return '[Truncated]';
    seen.add(value);
    return value.map((item) => redactValue(item, depth + 1, seen));
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return '[Circular]';
    if (depth >= MAX_DEPTH) return '[Truncated]';
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = isSecretKey(key) ? REDACTED : redactValue(inner, depth + 1, seen);
    }
    return out;
  }
  // Primitives and class instances (e.g. http.IncomingMessage) pass through unchanged;
  // pino serializers and the `redact` paths below handle request and response objects.
  return value;
}

/** Returns a copy of `object` with secret-looking keys censored at any depth. */
export function redactSecrets(object: Record<string, unknown>): Record<string, unknown> {
  return redactValue(object, 0, new WeakSet()) as Record<string, unknown>;
}

/** Header paths produced by pino-http's req/res serializers (lower-case header names). */
export const REDACTED_HTTP_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers["proxy-authorization"]',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
];

export interface LoggerOptions {
  level: string;
  /** Static fields on every line, e.g. `{ service: 'api', env: 'local' }`. */
  base?: Record<string, unknown>;
  /** Output stream; defaults to stdout. Tests pass a memory stream. */
  destination?: DestinationStream;
}

export function createLogger(options: LoggerOptions): Logger {
  const logger = pino(
    {
      level: options.level,
      base: options.base ?? null,
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
        log: redactSecrets,
        bindings: redactSecrets,
      },
      redact: { paths: [...REDACTED_HTTP_PATHS], censor: REDACTED },
    },
    options.destination,
  );

  // pino's child() replaces the bindings formatter with a no-op, so child bindings would skip
  // redactSecrets. Wrap child() on the root logger; children inherit it through their prototype.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with each child as `this`.
  const pinoChild = logger.child;
  logger.child = function redactingChild<ChildCustomLevels extends string = never>(
    this: Logger,
    bindings: Bindings,
    childOptions?: ChildLoggerOptions<ChildCustomLevels>,
  ): Logger<ChildCustomLevels> {
    return Reflect.apply(pinoChild, this, [redactSecrets(bindings), childOptions]);
  };
  return logger;
}
