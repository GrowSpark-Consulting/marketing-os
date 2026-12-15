/**
 * GET /api/v1/health: the process is up (no dependency checks). Used by the Render health check.
 * GET /api/v1/ready:  PostgreSQL and Redis are reachable. 200 with this body when ready,
 *                     otherwise 503 with the standard error body and per-dependency `details.checks`.
 */
import { z } from 'zod';

export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const dependencyStatusSchema = z.enum(['ok', 'error']);
export type DependencyStatus = z.infer<typeof dependencyStatusSchema>;

export const readinessChecksSchema = z.strictObject({
  database: dependencyStatusSchema,
  redis: dependencyStatusSchema,
});
export type ReadinessChecks = z.infer<typeof readinessChecksSchema>;

export const readyResponseSchema = z.strictObject({
  status: z.literal('ok'),
  checks: readinessChecksSchema,
});
export type ReadyResponse = z.infer<typeof readyResponseSchema>;
