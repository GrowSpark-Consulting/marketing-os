/**
 * Sites (Week 4 plan day 23; review W2, W7, W8). A site is a website or a separate landing site of one business, with its
 * theme, tracking IDs, WhatsApp button and a draft that every change moves to a new `draftVersion`.
 *
 * Routes (business routes, base `/api/v1/businesses/{businessId}`):
 *
 * | Call                                | Body or query                    | Answer                  | Who                  |
 * | ----------------------------------- | -------------------------------- | ----------------------- | -------------------- |
 * | `GET /sites`                        | `cursor`, `limit`                | `siteListSchema`        | everyone             |
 * | `POST /sites`                       | `createSiteRequestSchema`; IK    | 201 `siteSchema`        | Owner, Admin, Editor |
 * | `GET /sites/{siteId}`               |                                  | `siteSchema`            | everyone             |
 * | `PATCH /sites/{siteId}`             | `updateSiteRequestSchema`        | `siteSchema`            | Owner, Admin, Editor |
 * | `DELETE /sites/{siteId}`            | `?draftVersion=`                 | 204                     | Owner, Admin         |
 *
 * IK: an `Idempotency-Key` header is accepted (D15). Every change sends the `draftVersion` it started from; when somebody
 * else saved since, the answer is 409 `draft_changed` with the current version (`websiteConflictDetailsSchema`), as for
 * campaign drafts. A site of another business is 404.
 *
 * Owner: Developer B.
 */
import { z } from 'zod';
import { apiListSchema } from '../../shared/api.js';
import { e164PhoneSchema } from '../../shared/brain.js';
import { draftImageSchema, lineText, multilineText } from './content.js';

const isoDate = z.iso.datetime({ offset: false });

export const SITE_KINDS = ['website', 'landing'] as const;
export const siteKindSchema = z.enum(SITE_KINDS);
export type SiteKind = z.infer<typeof siteKindSchema>;

export const SITE_LIMITS = Object.freeze({
  sitesPerBusiness: 5,
  pagesPerSite: 50,
  sectionsPerPage: 40,
  /** The JSON of one page's sections, so one page cannot fill a snapshot with megabytes. */
  pageBytes: 200_000,
  nameMax: 80,
  whatsappMessageMax: 300,
});

/** Fonts the renderer ships. `noto_sans` also covers Hindi, Tamil, Gujarati and the other Indian scripts. */
export const SITE_FONTS = [
  'inter',
  'poppins',
  'lato',
  'merriweather',
  'playfair_display',
  'noto_sans',
] as const;
export const siteFontSchema = z.enum(SITE_FONTS);

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/, { error: 'Use #rrggbb in lower case.' });

/** The look of a site; new sites start from the Brain's brand kit. Never free CSS. */
export const siteThemeSchema = z.strictObject({
  primaryColor: hexColor,
  accentColor: hexColor,
  font: siteFontSchema,
  logo: draftImageSchema.nullable(),
});
export type SiteTheme = z.infer<typeof siteThemeSchema>;

/** Meta Pixel ID: digits only (review W7). */
export const metaPixelIdSchema = z
  .string()
  .regex(/^\d{5,20}$/, { error: 'A Pixel ID is 5 to 20 digits.' });
/** GA4 measurement ID: `G-` and letters or digits (review W7). */
export const ga4IdSchema = z
  .string()
  .regex(/^G-[A-Z0-9]{4,20}$/, { error: 'A GA4 measurement ID looks like G-AB12CD34EF.' });

/** Loaded on every page only when set (Week 4 plan day 25). */
export const siteTrackingSchema = z.strictObject({
  metaPixelId: metaPixelIdSchema.nullable(),
  ga4Id: ga4IdSchema.nullable(),
});

/** The click-to-chat button on every page (Week 4 plan day 25). A page can have its own message (`pages.ts`). */
export const siteWhatsappSchema = z.strictObject({
  /** E.164; null: no button. */
  number: e164PhoneSchema.nullable(),
  message: multilineText(SITE_LIMITS.whatsappMessageMax),
});

/**
 * The part of the free platform address (D25 of the Week 4 plan): `{slug}.{platform domain}`. Lower case letters, digits
 * and hyphens, 3 to 40 characters, unique on the platform (409 `slug_taken`, which never says by whom).
 */
export const siteSlugSchema = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, {
    error: 'Use 3 to 40 lower case letters, digits and hyphens, not at the start or end.',
  })
  .refine((slug) => !slug.includes('--'), { error: 'No two hyphens in a row.' });

/** Where a site's last publish stands. `waiting_approval`: read the approval by `approvalId` for its status. */
export const SITE_PUBLISH_STATES = ['idle', 'queued', 'waiting_approval', 'failed'] as const;
export const sitePublishStateSchema = z.enum(SITE_PUBLISH_STATES);

export const siteSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  kind: siteKindSchema,
  slug: z.string(),
  /** `https://{slug}.{platform domain}`: works from the first publish. */
  freeAddress: z.url(),
  theme: siteThemeSchema,
  tracking: siteTrackingSchema,
  whatsapp: siteWhatsappSchema,
  /** Goes up with every change of the site, its pages, their order and its settings (review W8). Send it with each change. */
  draftVersion: z.int().positive(),
  /** The version visitors see now; null: never published. */
  published: z
    .strictObject({
      versionId: z.uuid(),
      number: z.int().positive(),
      publishedAt: isoDate,
      /** The draft has changes since that version. */
      draftChanged: z.boolean(),
    })
    .nullable(),
  publishing: z.strictObject({
    state: sitePublishStateSchema,
    approvalId: z.uuid().nullable(),
    /** For `failed`: what went wrong, in a sentence for the user. */
    failureReason: z.string().nullable(),
  }),
  pageCount: z.int().nonnegative(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type Site = z.infer<typeof siteSchema>;

export const siteListSchema = apiListSchema(siteSchema);
export type SiteList = z.infer<typeof siteListSchema>;

/**
 * A new, empty site. The theme starts from the Brain's brand kit, the WhatsApp number from the Brain. `slug` left out: made
 * from the business's name. Start it with `POST /sites/{siteId}/generate` to have the AI write the pages.
 */
export const createSiteRequestSchema = z.strictObject({
  name: lineText(SITE_LIMITS.nameMax).pipe(z.string().min(1)),
  kind: siteKindSchema.default('website'),
  slug: siteSlugSchema.optional(),
});
export type CreateSiteRequest = z.input<typeof createSiteRequestSchema>;

export const updateSiteRequestSchema = z
  .strictObject({
    draftVersion: z.int().positive(),
    name: lineText(SITE_LIMITS.nameMax).pipe(z.string().min(1)).optional(),
    slug: siteSlugSchema.optional(),
    theme: siteThemeSchema.optional(),
    tracking: siteTrackingSchema.optional(),
    whatsapp: siteWhatsappSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 1, { error: 'Change at least one thing.' });
export type UpdateSiteRequest = z.input<typeof updateSiteRequestSchema>;

/** `?draftVersion=` of a DELETE. */
export const draftVersionQuerySchema = z.object({
  draftVersion: z.coerce.number<string>().pipe(z.int().positive()),
});

/** 409 `details.reason` of the website module's own edit routes (publish and domain reasons: `WEBSITE_CONFLICT_REASONS`). */
export const WEBSITE_EDIT_CONFLICT_REASONS = [
  /** Somebody saved since: load the site again. `details.draftVersion` is the current one. */
  'draft_changed',
  'slug_taken',
  /** Another page of this site has this path. */
  'path_taken',
  'site_limit_reached',
  'page_limit_reached',
  'section_limit_reached',
  /** The page's sections are larger than `SITE_LIMITS.pageBytes`. */
  'page_too_large',
  /** A published site is deleted only after it is taken offline (its domains released). */
  'site_is_live',
  /** An AI generation of this site is still queued or running. */
  'generation_running',
  /** Write with AI gave no usable proposal twice: write it yourself or try other words. */
  'ai_no_proposal',
] as const;
export type WebsiteEditConflictReason = (typeof WEBSITE_EDIT_CONFLICT_REASONS)[number];

export const websiteConflictDetailsSchema = z.strictObject({
  reason: z.enum(WEBSITE_EDIT_CONFLICT_REASONS),
  /** With `draft_changed`: the draft's version now. */
  draftVersion: z.int().positive().optional(),
});
export type WebsiteConflictDetails = z.infer<typeof websiteConflictDetailsSchema>;
