/**
 * Structured JSON logger (pino) with secret redaction (Week 1 plan, day 1; CLAUDE.md rule 9).
 *
 * Three layers, because pino applies them at different stages:
 * 1. `redactSecrets` runs on every log call's object and on child-logger bindings, at any depth, and
 *    censors any key named `authorization`, `cookie`, `set-cookie`, or ending in `password`, `key`,
 *    `token` or `secret` (case-insensitive). It also runs `scrubSecretValues` on every string value,
 *    error message and stack.
 * 2. `scrubSecretValues` (day 4, D13) replaces token-shaped text wherever it appears: Meta, OpenAI,
 *    Google, LinkedIn and Clerk tokens and keys, bearer tokens, token query parameters, vault
 *    master key entries, and the rows and values a database error quotes. It also runs on the log message; apps/api applies it to request URLs and queries.
 * 3. pino `redact` paths censor the HTTP headers that pino-http adds through its req/res serializers,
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

/**
 * Token shapes that must never reach a log line or an error report, wherever they appear in text
 * (a provider error message, a URL, a stack). Values the vault stores are replaced too, because
 * they come from these providers. Key-name redaction above remains the main layer; this one catches
 * values in free text.
 */
const SECRET_VALUE_PATTERNS: readonly [RegExp, string][] = [
  // Meta (Facebook, Instagram, WhatsApp Cloud API) access tokens.
  [/\bEAA[A-Za-z0-9]{16,}/g, REDACTED],
  // OpenAI API keys: sk-…, sk-proj-…, sk-svcacct-…, sk-admin-….
  [/\bsk-[A-Za-z0-9_-]{20,}/g, REDACTED],
  // Clerk (and similar) secret keys: sk_live_…, sk_test_….
  [/\bsk_(?:live|test)_[A-Za-z0-9]{16,}/g, REDACTED],
  // Google OAuth access and refresh tokens.
  [/\bya29\.[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b1\/\/[A-Za-z0-9_-]{20,}/g, REDACTED],
  // Resend API keys (our email provider, day 7).
  [/\bre_[A-Za-z0-9_]{20,}/g, REDACTED],
  // LinkedIn OAuth tokens.
  [/\bAQ[A-Za-z0-9_-]{60,}/g, REDACTED],
  // Any bearer token written into text.
  [/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, `$1${REDACTED}`],
  // Token-like query parameters in URLs. Not fragments (#…): browsers never send them to a server,
  // and the local log-only email sender prints invitation links (#token=…) on purpose (day 3).
  [
    /([?&](?:access_token|refresh_token|id_token|token|input_token|appsecret_proof|signed_request|code|client_secret|api_key|apikey|key|secret|password)=)[^&#\s"']+/gi,
    `$1${REDACTED}`,
  ],
  // Vault master key entries (VAULT_MASTER_KEYS format).
  [/\bv[1-9][0-9]{0,5}:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=/g, REDACTED],
  // Not secrets but customers (Week 10): Prisma prints the arguments of a wrong query (packages/db sets the short
  // format, which still has them), and PostgreSQL quotes the row or the value it refuses.
  [/(Invalid `[^`]{1,100}` invocation:?\s*)\{[\s\S]*\n\s*\}/g, `$1${REDACTED}`],
  [/(Failing row contains )\([\s\S]*?(?=\n\s+at |$)/g, `$1${REDACTED}`],
  [
    /(Key \([^)]*\)=)\([\s\S]*?\)(?= (?:already exists|is not present|is still referenced|conflicts))/g,
    `$1${REDACTED}`,
  ],
  [/(invalid input (?:syntax|value) for [^:"]{1,80}: )"[\s\S]*?"(?=$|\s|`)/g, `$1${REDACTED}`],
];

/** Replaces token-shaped text with `[Redacted]`. Safe on any string. */
export function scrubSecretValues(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS)
    out = out.replace(pattern, replacement);
  return out;
}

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
        ? typeof value === 'string'
          ? scrubSecretValues(value)
          : value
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
  if (typeof value === 'string') return scrubSecretValues(value);
  // Other primitives and class instances (e.g. http.IncomingMessage) pass through unchanged;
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
      // The message and its format arguments (logger.info('…%s', x)) skip the formatters above.
      hooks: {
        logMethod(args, method) {
          const scrubbed = args.map((arg: unknown) =>
            typeof arg === 'string' ? scrubSecretValues(arg) : arg,
          ) as typeof args;
          Reflect.apply(method, this, scrubbed);
        },
      },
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
