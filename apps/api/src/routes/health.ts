/**
 * GET /api/v1/health: the process is up. No dependency checks, so a database blip never makes
 *                     Render restart a healthy API.
 * GET /api/v1/ready:  PostgreSQL and Redis are reachable. 503 (standard error body, code SERVICE_UNAVAILABLE)
 *                     with `details.checks` when either is not.
 */
import {
  healthResponseSchema,
  readyResponseSchema,
  type DependencyStatus,
  type ReadinessChecks,
} from '@marketing-os/contracts';
import { ServiceUnavailableError } from '@marketing-os/core';
import { Router } from 'express';

export type ReadinessCheck = () => Promise<void>;

export interface ReadinessDependencies {
  database: ReadinessCheck;
  redis: ReadinessCheck;
}

export interface HealthRouterOptions {
  readiness: ReadinessDependencies;
  /** Upper bound for each dependency check. Default 3000 ms. */
  checkTimeoutMs?: number;
}

function withTimeout(check: ReadinessCheck, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`check timed out after ${timeoutMs} ms`));
    }, timeoutMs);
  });
  return Promise.race([check(), timeout]).finally(() => {
    clearTimeout(timer);
  });
}

export function healthRouter(options: HealthRouterOptions): Router {
  const router = Router();
  const timeoutMs = options.checkTimeoutMs ?? 3000;

  router.get('/health', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(healthResponseSchema.parse({ status: 'ok' }));
  });

  router.get('/ready', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const names = Object.keys(options.readiness) as (keyof ReadinessDependencies)[];
    const results = await Promise.allSettled(
      names.map((name) => withTimeout(options.readiness[name], timeoutMs)),
    );

    const checks = {} as Record<keyof ReadinessDependencies, DependencyStatus>;
    results.forEach((result, index) => {
      const name = names[index];
      if (name === undefined) return;
      checks[name] = result.status === 'fulfilled' ? 'ok' : 'error';
      if (result.status === 'rejected') {
        req.log.warn({ dependency: name, err: result.reason }, 'readiness check failed');
      }
    });

    const allOk = Object.values(checks).every((status) => status === 'ok');
    if (!allOk) {
      throw new ServiceUnavailableError('The service is not ready.', { details: { checks } });
    }
    res.json(readyResponseSchema.parse({ status: 'ok', checks: checks satisfies ReadinessChecks }));
  });

  return router;
}
