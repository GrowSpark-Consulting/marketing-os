/**
 * The website module's AI generation job (Week 4 plan day 24). The handler lives in apps/worker/src/jobs/website.
 *
 * - `site.generate` (ai queue): writes a site's draft pages from the accepted Brain with the heavy task `content.website`.
 *   The payload holds the site_generations row's ID only; the user's instruction stays in the row (CLAUDE.md rule 8).
 *
 * Publishing (`site.publish`) and domains (`domain.go_live`) are the gateway's job types (D33).
 *
 * Owner: Developer B.
 */
import { z } from 'zod';
import { jobPayloadBaseSchema, jobType } from '../job-type.js';

export const siteGenerateJob = jobType({
  name: 'site.generate',
  queue: 'ai',
  actor: 'ai',
  schema: jobPayloadBaseSchema.extend({ generationId: z.uuid() }),
  jobId: (payload) => `site-generate-${payload.generationId}`,
});
