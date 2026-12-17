/**
 * Request ID and request logging.
 *
 * Every response carries `X-Request-Id`. An incoming `X-Request-Id` (e.g. from a proxy) is reused
 * only if it is a short, safe token; otherwise a new UUID is generated. The same ID is on every log
 * line for the request (`req.id`) and in error bodies (`error.requestId`).
 */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REQUEST_ID_HEADER } from '@marketing-os/contracts';
import { redactSecrets, scrubSecretValues, type Logger } from '@marketing-os/core';
import type { Request } from 'express';
import { pinoHttp } from 'pino-http';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

export function resolveRequestId(incoming: string | string[] | undefined): string {
  return typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

/**
 * pino-http's request serializer output (after pino-std-serializers) skips the logger's formatters,
 * so its URL, query and params are scrubbed here: `?access_token=…` never reaches a log line (D13).
 */
function scrubRequest(req: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...req };
  if (typeof out.url === 'string') out.url = scrubSecretValues(out.url);
  for (const key of ['query', 'params'] as const) {
    const value = out[key];
    if (typeof value === 'object' && value !== null) {
      out[key] = redactSecrets({ ...(value as Record<string, unknown>) });
    }
  }
  return out;
}

export function requestLogger(logger: Logger) {
  return pinoHttp({
    logger,
    serializers: { req: scrubRequest },
    genReqId: (req: IncomingMessage, res: ServerResponse) => {
      const id = resolveRequestId(req.headers['x-request-id']);
      res.setHeader(REQUEST_ID_HEADER, id);
      return id;
    },
    // req.log lines carry only the request ID, not a full copy of the request.
    quietReqLogger: true,
    // The client address as the API sees it after 'trust proxy' (TRUST_PROXY_HOPS): the address rate
    // limits use. Set only on the "request completed" line.
    customProps: (req) => ({ clientIp: (req as Request).ip }),
    customLogLevel: (_req, res, err) => {
      if (err !== undefined || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    // Render polls the health check often; keep it out of the logs.
    autoLogging: { ignore: (req) => req.url === '/api/v1/health' },
  });
}

/** The request ID set by `requestLogger` (genReqId always returns a string). */
export function requestIdOf(req: Request): string {
  const id: unknown = req.id;
  return typeof id === 'string' ? id : '';
}
