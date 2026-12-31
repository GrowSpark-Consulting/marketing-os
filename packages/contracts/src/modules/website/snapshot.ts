/**
 * What the renderer reads (Week 4 plan days 24 and 25, decision D20 of that plan; review P5, P6). The publish job writes a
 * snapshot and the host map into the `sites-published` bucket; `apps/sites` reads only these, with a key that can only read
 * that bucket, and never calls our API. So a customer's site stays online when the app is down.
 *
 * A snapshot is its own strict schema, not the database rows: only what a visitor may see. No drafts, no hidden pages or
 * sections, no member names, no approval IDs, no spam settings of forms. The renderer validates it again on every load and
 * keeps serving the last good one when a new one does not parse.
 *
 * Keys (chosen by the server, `packages/storage`): the snapshot at `sites/{siteId}/versions/{versionNumber}.json`, the host
 * map entry at `hosts/{host}.json`. The business ID is in neither.
 *
 * Owner: Developer B.
 */
import { z } from 'zod';
import { publishedImageSchema } from './content.js';
import { pageKindSchema } from './pages.js';
import { publishedSectionContentSchema } from './sections.js';
import { formFieldSchema, FORM_CONSENT_CHANNELS } from './forms.js';
import { siteFontSchema } from './sites.js';

export const SNAPSHOT_SCHEMA_VERSION = 1;

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/);

/** A form as the visitor's browser needs it. The consent wording is the one of this version (review P5, F2). */
export const publishedFormSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  fields: z.array(formFieldSchema),
  consents: z.array(
    z.strictObject({ channel: z.enum(FORM_CONSENT_CHANNELS), wording: z.string() }),
  ),
  submitLabel: z.string(),
  successMessage: z.string(),
  /** After sending, offer "Continue on WhatsApp" with this message to the site's number. */
  continueOnWhatsapp: z.strictObject({ message: z.string() }).nullable(),
});
export type PublishedForm = z.infer<typeof publishedFormSchema>;

export const publishedPageSchema = z.strictObject({
  path: z.string(),
  title: z.string(),
  kind: pageKindSchema,
  seo: z.strictObject({
    title: z.string(),
    description: z.string(),
    noIndex: z.boolean(),
    shareImage: publishedImageSchema.nullable(),
  }),
  /** This page's WhatsApp message, already chosen between the page's and the site's. */
  whatsappMessage: z.string(),
  sections: z.array(z.strictObject({ id: z.uuid(), content: publishedSectionContentSchema })),
});
export type PublishedPage = z.infer<typeof publishedPageSchema>;

/** The business's details as they were at publish time (for contact details, map and local business markup). */
export const publishedBusinessSchema = z.strictObject({
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  hours: z.string().nullable(),
  city: z.string().nullable(),
});

export const siteSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(SNAPSHOT_SCHEMA_VERSION),
  siteId: z.uuid(),
  versionNumber: z.int().positive(),
  publishedAt: z.iso.datetime({ offset: false }),
  /** Where forms are sent (`POST {apiOrigin}/api/v1/public/forms/{formId}/submissions`). */
  apiOrigin: z.url({ protocol: /^https?$/ }),
  site: z.strictObject({
    name: z.string(),
    /** Language of the pages, for `<html lang>`. */
    language: z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/),
    theme: z.strictObject({
      primaryColor: hexColor,
      accentColor: hexColor,
      font: siteFontSchema,
      logo: publishedImageSchema.nullable(),
    }),
    tracking: z.strictObject({
      metaPixelId: z
        .string()
        .regex(/^\d{5,20}$/)
        .nullable(),
      ga4Id: z
        .string()
        .regex(/^G-[A-Z0-9]{4,20}$/)
        .nullable(),
    }),
    whatsappNumber: z
      .string()
      .regex(/^\+[1-9]\d{6,14}$/)
      .nullable(),
  }),
  business: publishedBusinessSchema,
  menu: z.array(z.strictObject({ title: z.string(), path: z.string() })),
  /** Visible pages only. */
  pages: z.array(publishedPageSchema).min(1),
  /** The forms its pages use, by ID. */
  forms: z.array(publishedFormSchema),
});
export type SiteSnapshot = z.infer<typeof siteSnapshotSchema>;

/**
 * How a host is served (Week 4 plan day 26, D23 of that plan). `full_site`: every path from the snapshot. `folder`: only
 * `/blog` and `/offers` from the snapshot, every other request passed to `originHost` (mode 2), or the client's own
 * server sends those two folders to us (mode 3).
 */
export const HOST_SERVE_MODES = ['full_site', 'folder'] as const;

/**
 * One entry of the host map: which site and version a host shows (review P6). The host is lower case, without port and
 * without a dot at the end, and is matched whole. Unknown host: "site not found".
 */
export const hostMapEntrySchema = z.strictObject({
  host: z.string(),
  siteId: z.uuid(),
  versionNumber: z.int().positive(),
  serve: z.enum(HOST_SERVE_MODES),
  /** Mode 2 only: the client's own server, checked to be public; the renderer passes other paths to this host only. */
  originHost: z.string().nullable(),
  /** The address every page names as canonical (the main domain, else the free address). */
  canonicalOrigin: z.url({ protocol: /^https$/ }),
  updatedAt: z.iso.datetime({ offset: false }),
});
export type HostMapEntry = z.infer<typeof hostMapEntrySchema>;
