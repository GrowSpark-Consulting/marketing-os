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

/**
 * `domain.check` (day 26): one hidden repeating task per business while it has domains (CLAUDE.md rule 8, scheduled_tasks).
 * Checks DNS, the certificate and the client's own server of every domain of the business, then sets its own next run:
 * every few minutes while a domain is not ready, a few times a day once they all are, not at all without domains.
 */
export const domainCheckJob = jobType({
  name: 'domain.check',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema,
  restartAfterMs: 60 * 60 * 1000,
});

/**
 * `form.privacy_cleanup` (day 28; review F11): one hidden task per business while it keeps a visitor's IP address or
 * browser. Clears them 90 days after the submission, then sets its next run for the oldest one left; none left: it ends.
 * The public form endpoint schedules it when it stores them.
 */
export const formPrivacyCleanupJob = jobType({
  name: 'form.privacy_cleanup',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema,
  restartAfterMs: 60 * 60 * 1000,
});

/** How long a form submission keeps the visitor's IP address and browser (review F11). */
export const FORM_SUBMISSION_PRIVACY_DAYS = 90;

/** `site.hosts` (day 26): writes the host map entries of a site's live version again (a domain removed, a lock lifted). */
export const siteHostsJob = jobType({
  name: 'site.hosts',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({ siteId: z.uuid() }),
});

/**
 * `site.offline` (day 26; D36): takes every site of the business off the host map at once, when its deletion is scheduled.
 * Runs while the business is locked. The rows stay, so a cancelled deletion can put the sites back (`site.hosts`).
 */
export const siteOfflineJob = jobType({
  name: 'site.offline',
  queue: 'default',
  actor: 'system',
  whileLocked: true,
  schema: jobPayloadBaseSchema,
  attempts: 10,
});
