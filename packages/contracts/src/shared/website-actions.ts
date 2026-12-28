/**
 * The website's two actions of the action gateway (V1 plan 9.7; D33). The website module's own routes call
 * `gateway.execute({ type, input })` with these; the approval rules live in the gateway.
 *
 * - `site.publish`: the first publish of a site, and every publish by the AI, waits in the Approvals inbox. Later
 *   an Owner's or Admin's runs directly and an Editor's waits.
 * - `domain.go_live`: always waits in the Approvals inbox.
 */
import { z } from 'zod';

export const SITE_PUBLISH_ACTION = 'site.publish';
export const DOMAIN_GO_LIVE_ACTION = 'domain.go_live';

/** Publish the draft as it was on the screen, or an earlier version again (a rollback). Exactly one of them. */
export const sitePublishInputSchema = z
  .strictObject({
    siteId: z.uuid(),
    /** The draft's version on the screen; another one now is 409 `draft_changed`. */
    draftVersion: z.int().positive().optional(),
    /** The `site_versions` row to publish again, as a new version. */
    rollbackToVersionId: z.uuid().optional(),
  })
  .refine((i) => (i.draftVersion === undefined) !== (i.rollbackToVersionId === undefined), {
    message: 'Send draftVersion or rollbackToVersionId, not both.',
  });
export type SitePublishInput = z.infer<typeof sitePublishInputSchema>;

export const domainGoLiveInputSchema = z.strictObject({ domainId: z.uuid() });
export type DomainGoLiveInput = z.infer<typeof domainGoLiveInputSchema>;

/** 409 `details.reason` of the two actions, besides `draft_changed`. */
export const WEBSITE_CONFLICT_REASONS = ['site_not_published', 'domain_not_ready'] as const;
export type WebsiteConflictReason = (typeof WEBSITE_CONFLICT_REASONS)[number];
