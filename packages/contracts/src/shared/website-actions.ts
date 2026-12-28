/**
 * The website's two actions of the action gateway (V1 plan 9.7; D33). The website module's own routes call
 * `gateway.execute({ type, input })` with these; the approval rules live in the gateway.
 *
 * - An Owner or Admin approves their own request at the click (D16), but has to confirm it first: without
 *   `confirm: true` and the `summaryVersion` they saw, the answer is 409 `confirmation_required` with
 *   `details.summary` (goLiveSummarySchema): exactly what goes live. Show it, then send the same request again with
 *   both fields. When something changed in between, the answer is 409 again, with the new summary.
 * - An Editor's request waits in the Approvals inbox; the AI's always does, also on Autopilot.
 *
 * Put `...goLiveConfirmationFields` in the request schemas of the website module's publish, rollback and domain routes.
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
    error: 'Send draftVersion or rollbackToVersionId, not both.',
  });
export type SitePublishInput = z.infer<typeof sitePublishInputSchema>;

export const domainGoLiveInputSchema = z.strictObject({ domainId: z.uuid() });
export type DomainGoLiveInput = z.infer<typeof domainGoLiveInputSchema>;

/** 409 `details.reason` of the two actions, besides `draft_changed`. */
export const WEBSITE_CONFLICT_REASONS = [
  'site_not_published',
  'domain_not_ready',
  /** Owner or Admin: show `details.summary`, then send again with `confirm` and `summaryVersion`. */
  'confirmation_required',
] as const;
export type WebsiteConflictReason = (typeof WEBSITE_CONFLICT_REASONS)[number];

/** For the request bodies of publish, rollback and domain routes; pass them on to `gateway.execute`. */
export const goLiveConfirmationFields = {
  confirm: z.literal(true).optional(),
  /** `version` of the summary the person confirmed. */
  summaryVersion: z.string().min(1).max(64).optional(),
};

/** At most this many pages are listed; `pageCount` is always the full number. */
export const GO_LIVE_SUMMARY_PAGES = 500;

/** Exactly what goes live: `details.summary` of a 409 `confirmation_required`. */
export const goLiveSummarySchema = z.strictObject({
  /** Send it back as `summaryVersion`. It changes when anything below changes. */
  version: z.string(),
  action: z.enum([SITE_PUBLISH_ACTION, DOMAIN_GO_LIVE_ACTION]),
  siteName: z.string(),
  /** The pages visitors can open from then on. */
  pages: z.array(z.strictObject({ path: z.string(), title: z.string() })),
  pageCount: z.int().nonnegative(),
  /** `draft`: this version of the draft. `published_version`: this earlier (or, for a domain, live) version. */
  snapshot: z.strictObject({
    kind: z.enum(['draft', 'published_version']),
    version: z.int().positive(),
  }),
  /** Nothing of this site was public before. */
  firstPublish: z.boolean(),
  /** Where visitors see it: the domain that goes live, or for a publish the site's live domains (can be none). */
  domains: z.array(
    z.strictObject({
      domain: z.string(),
      /** In words: "We host the whole website". */
      modeLabel: z.string(),
      /** Folder mode: the server all other pages come from. */
      originAddress: z.string().nullable(),
    }),
  ),
});
export type GoLiveSummary = z.infer<typeof goLiveSummarySchema>;
