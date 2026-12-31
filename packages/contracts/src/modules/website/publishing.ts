/**
 * AI generation, Write with AI, publishing and version history (Week 4 plan day 24; review P1 to P4; D33).
 *
 * Routes (base `/api/v1/businesses/{businessId}/sites/{siteId}`):
 *
 * | Call                                       | Body or query                        | Answer                              | Who                  |
 * | ------------------------------------------ | ------------------------------------ | ----------------------------------- | -------------------- |
 * | `POST /generate`                           | `generateSiteRequestSchema`; IK      | 202 `siteGenerationSchema`          | Owner, Admin, Editor |
 * | `GET /generation`                          |                                      | `siteGenerationSchema` or 404       | everyone             |
 * | `POST /pages/{pageId}/sections/{sectionId}/write-with-ai` | `writeSectionWithAiRequestSchema` | `writeSectionWithAiResponseSchema` | Owner, Admin, Editor |
 * | `POST /publish`                            | `publishSiteRequestSchema`; IK       | `actionResultSchema` (shared)       | Owner, Admin, Editor |
 * | `GET /versions`                            | `cursor`, `limit`                    | `siteVersionListSchema`             | everyone             |
 * | `POST /versions/{versionId}/rollback`      | `rollbackSiteRequestSchema`; IK      | `actionResultSchema` (shared)       | Owner, Admin, Editor |
 *
 * And at the business (base `/api/v1/businesses/{businessId}`), day 27:
 *
 * | Call                    | Query                                | Answer                          | Who      |
 * | ----------------------- | ------------------------------------ | ------------------------------- | -------- |
 * | `GET /published-pages`  | `publishedPagesQuerySchema`          | `publishedPageLinkListSchema`   | everyone |
 *
 * - **Published pages** are the pages visitors can open now (the live version of each site), with their full address on the
 *   site's main domain. The ad wizard (Meta, step 4) offers the landing and campaign pages; our ads add their UTM tags.
 *
 * - **Generate** is the heavy AI task `content.website` (unit: page). Without `confirmed: true` it answers 428
 *   AI_CONFIRM_REQUIRED with the estimate, as every heavy task (shared `ai.ts`). It writes into the draft only: nothing is
 *   published. A page the AI could not write in the section library's shape is kept with empty sections for the user.
 * - **Write with AI** rewrites one section from an instruction (`content.everyday`, no notice). It answers a proposal and
 *   saves nothing: the user takes it with `PATCH …/sections/{sectionId}`.
 * - **Publish and rollback** go only through the action gateway (`site.publish`, D33). An Owner or Admin first gets 409
 *   `confirmation_required` with the summary (`goLiveSummarySchema`), then sends the same request with `confirm` and
 *   `summaryVersion`. An Editor's and the AI's wait in the Approvals inbox. Other 409 reasons: `draft_changed`,
 *   `site_not_published` (rollback of a site never published). A rollback publishes the old snapshot again as a new
 *   version: history is never rewritten.
 *
 * Owner: Developer B.
 */
import { z } from 'zod';
import { apiListSchema } from '../../shared/api.js';
import { goLiveConfirmationFields } from '../../shared/website-actions.js';
import { lineText } from './content.js';
import { pageKindSchema } from './pages.js';
import { sectionContentSchema } from './sections.js';

const isoDate = z.iso.datetime({ offset: false });

/** The AI task names (data in `ai_feature_tiers`). */
export const SITE_GENERATE_AI_TASK = 'content.website';
export const SECTION_WRITE_AI_TASK = 'content.everyday';

// ---- Generation ------------------------------------------------------------------------------------------------------

/**
 * Write the site's pages from the accepted Brain: Home, About, Services, Contact, and one page per main service. Pages that
 * exist are kept unless `replaceExisting`; then the draft's pages are replaced (the published version stays as it is).
 */
export const generateSiteRequestSchema = z.strictObject({
  draftVersion: z.int().positive(),
  /** After the heavy-task notice (V1 plan 9.8). */
  confirmed: z.boolean().optional(),
  replaceExisting: z.boolean().default(false),
  /** Anything the user wants the AI to keep in mind: "We only do kids' dentistry". */
  instruction: lineText(500).optional(),
});
export type GenerateSiteRequest = z.input<typeof generateSiteRequestSchema>;

export const SITE_GENERATION_STATES = ['queued', 'planning', 'writing', 'done', 'failed'] as const;
export const siteGenerationStateSchema = z.enum(SITE_GENERATION_STATES);

/** The site's latest generation. Read it again every 3 seconds until `done` or `failed`. */
export const siteGenerationSchema = z.strictObject({
  id: z.uuid(),
  state: siteGenerationStateSchema,
  /** Pages planned so far, and how many of them are written. */
  pagesPlanned: z.int().nonnegative(),
  pagesWritten: z.int().nonnegative(),
  /** Sections the AI could not write in the right shape, left empty for the user. */
  sectionsLeftEmpty: z.int().nonnegative(),
  /** For `failed`: in a sentence for the user. Credits are not charged for what was not written. */
  failureReason: z.string().nullable(),
  creditsUsed: z.number().nonnegative(),
  startedAt: isoDate,
  finishedAt: isoDate.nullable(),
});
export type SiteGeneration = z.infer<typeof siteGenerationSchema>;

// ---- Write with AI ---------------------------------------------------------------------------------------------------

export const writeSectionWithAiRequestSchema = z.strictObject({
  draftVersion: z.int().positive(),
  /** "Make it shorter", "Mention the free first visit". */
  instruction: lineText(500).pipe(z.string().min(1)),
});
export type WriteSectionWithAiRequest = z.infer<typeof writeSectionWithAiRequestSchema>;

/** A proposal: the same section type, checked against the section library. Nothing is saved. */
export const writeSectionWithAiResponseSchema = z.strictObject({
  content: sectionContentSchema,
  creditsUsed: z.number().nonnegative(),
});
export type WriteSectionWithAiResponse = z.infer<typeof writeSectionWithAiResponseSchema>;

// ---- Publish and versions --------------------------------------------------------------------------------------------

/** Publish the draft as it is on the screen. */
export const publishSiteRequestSchema = z.strictObject({
  draftVersion: z.int().positive(),
  ...goLiveConfirmationFields,
});
export type PublishSiteRequest = z.infer<typeof publishSiteRequestSchema>;

export const rollbackSiteRequestSchema = z.strictObject({ ...goLiveConfirmationFields });
export type RollbackSiteRequest = z.infer<typeof rollbackSiteRequestSchema>;

/** Who published: a member, or the AI after an approval. */
export const versionPublisherSchema = z.strictObject({
  kind: z.enum(['member', 'ai']),
  userId: z.uuid().nullable(),
  name: z.string().nullable(),
});

/** A published version. Immutable: never changed or deleted while the site exists. */
export const siteVersionSchema = z.strictObject({
  id: z.uuid(),
  /** 1, 2, 3…, per site, in the order they were published. */
  number: z.int().positive(),
  /** `rollback`: the snapshot of `rolledBackFrom` published again. */
  kind: z.enum(['publish', 'rollback']),
  rolledBackFrom: z.int().positive().nullable(),
  /** The draft version it was made from; null for a rollback. */
  draftVersion: z.int().positive().nullable(),
  /** SHA-256 of the snapshot, hex. Two versions with the same hash show the same site. */
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  pageCount: z.int().nonnegative(),
  publishedBy: versionPublisherSchema,
  approvalId: z.uuid().nullable(),
  publishedAt: isoDate,
  /** The version visitors see now. */
  live: z.boolean(),
});
export type SiteVersion = z.infer<typeof siteVersionSchema>;

/** Newest first. */
export const siteVersionListSchema = apiListSchema(siteVersionSchema);
export type SiteVersionList = z.infer<typeof siteVersionListSchema>;

// ---- Published pages (day 27) -----------------------------------------------------------------------------------------

/** Kinds to list; left out: landing and campaign pages, what an ad opens. */
export const publishedPagesQuerySchema = z.strictObject({
  kind: z.enum(['all', 'offers']).default('offers'),
});

/** A page visitors can open now. */
export const publishedPageLinkSchema = z.strictObject({
  siteId: z.uuid(),
  siteName: z.string(),
  path: z.string(),
  title: z.string(),
  kind: pageKindSchema,
  /** The full address on the site's main domain: a live own domain, else the free address. */
  url: z.url({ protocol: /^https?$/ }),
});
export type PublishedPageLink = z.infer<typeof publishedPageLinkSchema>;

/** All of them, sites in the order they were made; no paging (a business has a few sites of at most 50 pages). */
export const publishedPageLinkListSchema = z.strictObject({
  data: z.array(publishedPageLinkSchema),
  nextCursor: z.null(),
});
export type PublishedPageLinkList = z.infer<typeof publishedPageLinkListSchema>;
