/**
 * Pages, the navigation menu, the section editor and section templates (Week 4 plan day 23). Editing is by sections: add,
 * edit, hide, duplicate, reorder, delete, save as a template, insert a template. There is no free drag-and-drop (V1 plan
 * 3.2).
 *
 * Routes (base `/api/v1/businesses/{businessId}/sites/{siteId}`). Every change sends the site's `draftVersion` and answers
 * with the changed page, which carries the site's new `siteDraftVersion`.
 *
 * | Call                                                  | Body or query                         | Answer               |
 * | ----------------------------------------------------- | ------------------------------------- | -------------------- |
 * | `GET /pages`                                          |                                       | `sitePageListSchema`     |
 * | `POST /pages`                                         | `createPageRequestSchema`; IK         | 201 `pageSchema`     |
 * | `GET /pages/{pageId}`                                 |                                       | `pageSchema`         |
 * | `PATCH /pages/{pageId}`                               | `updatePageRequestSchema`             | `pageSchema`         |
 * | `POST /pages/{pageId}/duplicate`                      | `duplicatePageRequestSchema`; IK      | 201 `pageSchema`     |
 * | `DELETE /pages/{pageId}`                              | `?draftVersion=`                      | 204                  |
 * | `PUT /navigation`                                     | `updateNavigationRequestSchema`       | `sitePageListSchema`     |
 * | `POST /pages/{pageId}/sections`                       | `addSectionRequestSchema`; IK         | 201 `pageSchema`     |
 * | `PATCH /pages/{pageId}/sections/{sectionId}`          | `updateSectionRequestSchema`          | `pageSchema`         |
 * | `POST /pages/{pageId}/sections/{sectionId}/duplicate` | `{ draftVersion }`; IK                | 201 `pageSchema`     |
 * | `PUT /pages/{pageId}/sections/order`                  | `reorderSectionsRequestSchema`        | `pageSchema`         |
 * | `DELETE /pages/{pageId}/sections/{sectionId}`         | `?draftVersion=`                      | `pageSchema`         |
 *
 * Section templates (base `/api/v1/businesses/{businessId}`): `GET /section-templates` (`?type=`) → `sectionTemplateListSchema`;
 * `POST /section-templates` (`createSectionTemplateRequestSchema`; IK) → 201 `sectionTemplateSchema`;
 * `DELETE /section-templates/{templateId}` → 204. Starter templates (`source: 'starter'`) cannot be deleted (404).
 *
 * Reading: everyone. Changing: Owner, Admin, Editor (D2). Another business's site, page, section or template: 404.
 *
 * Owner: Developer B.
 */
import { z } from 'zod';
import { apiListSchema } from '../../shared/api.js';
import { draftImageSchema, lineText, multilineText } from './content.js';
import { sectionContentSchema, sectionSchema, sectionTypeSchema } from './sections.js';
import { SITE_LIMITS } from './sites.js';

const isoDate = z.iso.datetime({ offset: false });

/** `page`: an ordinary page. `landing` and `campaign`: under `/offers/…`, for ads and offers (Week 4 plan day 27). */
export const PAGE_KINDS = ['page', 'landing', 'campaign'] as const;
export const pageKindSchema = z.enum(PAGE_KINDS);
export type PageKind = z.infer<typeof pageKindSchema>;

/** Where landing and campaign pages live; only they may use it. */
export const OFFERS_PATH = '/offers';
/** Where the blog will live (Week 5); no page may use it. */
export const BLOG_PATH = '/blog';

/**
 * Paths no page may have, also not below them: the blog, the renderer's own files and the search engine files. `/offers`
 * itself is the list of offers; pages go below it.
 */
export const RESERVED_PATHS = Object.freeze([
  BLOG_PATH,
  OFFERS_PATH,
  '/api',
  '/_next',
  '/_forms',
  '/sitemap.xml',
  '/robots.txt',
  '/favicon.ico',
]);

export const PAGE_PATH_MAX_DEPTH = 3;

/**
 * A page path: `/`, `/about`, `/services/root-canal`, `/offers/diwali-check-up`. Lower case letters, digits and hyphens,
 * at most three parts, no `%`, no `.`: so there is nothing to decode, and `/Blog`, `/blog/` and `/%62log` cannot slip past
 * the reserved list.
 */
export const pagePathSchema = z
  .string()
  .max(200)
  .regex(/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*){0,2})?$/, {
    error: 'Use "/" or parts of lower case letters, digits and hyphens, like /services/root-canal.',
  });

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/** Why a page of this kind cannot have this path; null: it can. The API checks the same and answers 400. */
export function pagePathProblem(path: string, kind: PageKind): string | null {
  if (kind === 'page') {
    const reserved = RESERVED_PATHS.find((r) => under(path, r));
    return reserved === undefined
      ? null
      : `${reserved} is kept for the website itself. Choose another path.`;
  }
  if (!path.startsWith(`${OFFERS_PATH}/`))
    return `Landing and campaign pages go under ${OFFERS_PATH}/.`;
  return null;
}

/** Search engines and link previews (Week 4 plan day 25). Empty: the page title and the site's defaults. */
export const pageSeoSchema = z.strictObject({
  title: lineText(70),
  description: multilineText(170),
  /** Ask search engines not to list this page (e.g. a thank-you page). */
  noIndex: z.boolean(),
  /** The picture of a link preview. */
  shareImage: draftImageSchema.nullable(),
});
export type PageSeo = z.infer<typeof pageSeoSchema>;

/** A page without its sections, for lists and the menu. */
export const pageSummarySchema = z.strictObject({
  id: z.uuid(),
  siteId: z.uuid(),
  path: z.string(),
  title: z.string(),
  kind: pageKindSchema,
  /** Kept in the draft, not published. */
  hidden: z.boolean(),
  /** In the menu at this place (0 first); null: not in the menu. */
  menuOrder: z.int().nonnegative().nullable(),
  sectionCount: z.int().nonnegative(),
  updatedAt: isoDate,
});
export type PageSummary = z.infer<typeof pageSummarySchema>;

export const pageSchema = pageSummarySchema.safeExtend({
  seo: pageSeoSchema,
  /** This page's text for the WhatsApp button; null: the site's. */
  whatsappMessage: z.string().nullable(),
  sections: z.array(sectionSchema),
  /** The site's draft version after this change: send it with the next one. */
  siteDraftVersion: z.int().positive(),
});
export type Page = z.infer<typeof pageSchema>;

/** All pages of a site, menu pages first in menu order, then the others by path. Not paginated: at most 50. */
export const sitePageListSchema = z.strictObject({
  data: z.array(pageSummarySchema).max(SITE_LIMITS.pagesPerSite),
  nextCursor: z.null(),
  siteDraftVersion: z.int().positive(),
});
export type SitePageList = z.infer<typeof sitePageListSchema>;

const pageTitle = lineText(80).pipe(z.string().min(1));

export const createPageRequestSchema = z
  .strictObject({
    draftVersion: z.int().positive(),
    title: pageTitle,
    path: pagePathSchema,
    kind: pageKindSchema.default('page'),
    /** Put it at the end of the menu. Default: yes for `page`, no for landing and campaign pages. */
    inMenu: z.boolean().optional(),
  })
  .superRefine((body, ctx) => {
    const problem = pagePathProblem(body.path, body.kind);
    if (problem !== null) ctx.addIssue({ code: 'custom', path: ['path'], message: problem });
  });
export type CreatePageRequest = z.input<typeof createPageRequestSchema>;

export const updatePageRequestSchema = z
  .strictObject({
    draftVersion: z.int().positive(),
    title: pageTitle.optional(),
    /** Checked against the page's kind by the API (400 with the same words as `pagePathProblem`). */
    path: pagePathSchema.optional(),
    hidden: z.boolean().optional(),
    seo: pageSeoSchema.optional(),
    whatsappMessage: multilineText(SITE_LIMITS.whatsappMessageMax).nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 1, { error: 'Change at least one thing.' });
export type UpdatePageRequest = z.input<typeof updatePageRequestSchema>;

/** A copy of the page with all its sections, hidden ones too, at a new path. Not in the menu. */
export const duplicatePageRequestSchema = z.strictObject({
  draftVersion: z.int().positive(),
  title: pageTitle,
  path: pagePathSchema,
});
export type DuplicatePageRequest = z.infer<typeof duplicatePageRequestSchema>;

/** The menu: these pages in this order; every other page leaves the menu. Hidden pages may be listed (they stay hidden). */
export const updateNavigationRequestSchema = z.strictObject({
  draftVersion: z.int().positive(),
  pageIds: z
    .array(z.uuid())
    .max(12)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'A page is listed twice.' }),
});
export type UpdateNavigationRequest = z.infer<typeof updateNavigationRequestSchema>;

// ---- Sections --------------------------------------------------------------------------------------------------------

/** Add a new section, or a copy of a template. `position` 0 is the top; left out: at the end. */
export const addSectionRequestSchema = z
  .strictObject({
    draftVersion: z.int().positive(),
    position: z.int().nonnegative().optional(),
    content: sectionContentSchema.optional(),
    templateId: z.uuid().optional(),
  })
  .refine((body) => (body.content === undefined) !== (body.templateId === undefined), {
    error: 'Send content or templateId, not both.',
  });
export type AddSectionRequest = z.input<typeof addSectionRequestSchema>;

/** `content` replaces the whole content of the section; its `type` cannot change (400). */
export const updateSectionRequestSchema = z
  .strictObject({
    draftVersion: z.int().positive(),
    content: sectionContentSchema.optional(),
    hidden: z.boolean().optional(),
  })
  .refine((body) => body.content !== undefined || body.hidden !== undefined, {
    error: 'Send content or hidden.',
  });
export type UpdateSectionRequest = z.input<typeof updateSectionRequestSchema>;

export const duplicateSectionRequestSchema = z.strictObject({ draftVersion: z.int().positive() });

/** Every section of the page, each once, in the new order. */
export const reorderSectionsRequestSchema = z.strictObject({
  draftVersion: z.int().positive(),
  sectionIds: z
    .array(z.uuid())
    .max(SITE_LIMITS.sectionsPerPage)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'A section is listed twice.' }),
});
export type ReorderSectionsRequest = z.infer<typeof reorderSectionsRequestSchema>;

// ---- Section templates -----------------------------------------------------------------------------------------------

/** `starter`: ours, for every business. `business`: saved by this business. */
export const SECTION_TEMPLATE_SOURCES = ['starter', 'business'] as const;

export const sectionTemplateSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  source: z.enum(SECTION_TEMPLATE_SOURCES),
  type: sectionTypeSchema,
  content: sectionContentSchema,
  createdAt: isoDate,
});
export type SectionTemplate = z.infer<typeof sectionTemplateSchema>;

export const sectionTemplateListSchema = apiListSchema(sectionTemplateSchema);

export const sectionTemplateListQuerySchema = z.object({
  type: sectionTypeSchema.optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number<string>().pipe(z.int().min(1).max(100)).default(20),
});

/** Save a section as a reusable template: from a section of a page, or from content. */
export const createSectionTemplateRequestSchema = z
  .strictObject({
    name: lineText(80).pipe(z.string().min(1)),
    fromSection: z
      .strictObject({ siteId: z.uuid(), pageId: z.uuid(), sectionId: z.uuid() })
      .optional(),
    content: sectionContentSchema.optional(),
  })
  .refine((body) => (body.fromSection === undefined) !== (body.content === undefined), {
    error: 'Send fromSection or content, not both.',
  });
export type CreateSectionTemplateRequest = z.input<typeof createSectionTemplateRequestSchema>;
