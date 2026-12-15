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
import type { Logger } from '@marketing-os/core';
import type { Request } from 'express';
import { pinoHttp } from 'pino-http';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

export function resolveRequestId(incoming: string | string[] | undefined): string {
  return typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

export function requestLogger(logger: Logger) {
  return pinoHttp({
    logger,
    genReqId: (req: IncomingMessage, res: ServerResponse) => {
      const id = resolveRequestId(req.headers['x-request-id']);
      res.setHeader(REQUEST_ID_HEADER, id);
      return id;
    },
    // req.log lines carry only the request ID, not a full copy of the request.
    quietReqLogger: true,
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
