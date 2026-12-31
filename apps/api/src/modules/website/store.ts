/**
 * Shared pieces of the website module's routes (Week 4 plan day 23; contracts modules/website/): turning rows into
 * contract shapes, raising the site's draft version, and checking that the pictures and forms a section names belong to
 * the current business (review W5).
 */
import {
  pageSeoSchema,
  sectionContentSchema,
  sectionMediaIds,
  sectionSchema,
  siteThemeSchema,
  SITE_LIMITS,
  type DraftImage,
  type Page,
  type PageSummary,
  type Section,
  type SectionContent,
  type Site,
  type SiteTheme,
} from '@marketing-os/contracts';
import {
  ConflictError,
  InternalError,
  NotFoundError,
  ValidationError,
  getContext,
  readStoredBrainFields,
} from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { z } from 'zod';

/** The free address's domain (D25 of the Week 4 plan). Platform config; the default is for local work. */
export function sitesPlatformDomain(): string {
  const value = process.env['SITES_PLATFORM_DOMAIN'];
  return value === undefined || value.trim() === ''
    ? 'sites.localhost'
    : value.trim().toLowerCase();
}

export const freeAddressOf = (slug: string) => `https://${slug}.${sitesPlatformDomain()}`;

export type Db = Pick<
  TenantTransaction,
  'site' | 'sitePage' | 'mediaAsset' | 'form' | 'siteVersion'
>;

export function db(): Db {
  return getContext().db;
}

// ---- Rows to contract shapes ----------------------------------------------------------------------------------------

export interface SiteRow {
  id: string;
  name: string;
  kind: 'website' | 'landing';
  slug: string;
  theme: unknown;
  metaPixelId: string | null;
  ga4Id: string | null;
  whatsappNumber: string | null;
  whatsappMessage: string;
  draftVersion: number;
  publishState: 'idle' | 'queued' | 'waiting_approval' | 'failed';
  publishApprovalId: string | null;
  publishFailure: string | null;
  liveVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LiveVersionRow {
  id: string;
  number: number;
  publishedAt: Date;
  draftVersion: number | null;
}

export function toSite(row: SiteRow, pageCount: number, live: LiveVersionRow | null): Site {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    slug: row.slug,
    freeAddress: freeAddressOf(row.slug),
    theme: parseStored(siteThemeSchema, row.theme),
    tracking: { metaPixelId: row.metaPixelId, ga4Id: row.ga4Id },
    whatsapp: { number: row.whatsappNumber, message: row.whatsappMessage },
    draftVersion: row.draftVersion,
    published:
      live === null
        ? null
        : {
            versionId: live.id,
            number: live.number,
            publishedAt: live.publishedAt.toISOString(),
            // A rollback has no draft version: the draft differs from what is live unless it was published as is.
            draftChanged: live.draftVersion !== row.draftVersion,
          },
    publishing: {
      state: row.publishState,
      approvalId: row.publishApprovalId,
      failureReason: row.publishFailure,
    },
    pageCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface PageRow {
  id: string;
  siteId: string;
  path: string;
  title: string;
  kind: 'page' | 'landing' | 'campaign';
  hidden: boolean;
  menuOrder: number | null;
  seo: unknown;
  whatsappMessage: string | null;
  sections: unknown;
  updatedAt: Date;
}

const storedSections = z.array(sectionSchema);

export function sectionsOf(row: Pick<PageRow, 'sections'>): Section[] {
  return parseStored(storedSections, row.sections);
}

export function toPageSummary(row: PageRow): PageSummary {
  return {
    id: row.id,
    siteId: row.siteId,
    path: row.path,
    title: row.title,
    kind: row.kind,
    hidden: row.hidden,
    menuOrder: row.menuOrder,
    sectionCount: Array.isArray(row.sections) ? row.sections.length : 0,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPage(row: PageRow, siteDraftVersion: number): Page {
  return {
    ...toPageSummary(row),
    seo: parseStored(pageSeoSchema, row.seo),
    whatsappMessage: row.whatsappMessage,
    sections: sectionsOf(row),
    siteDraftVersion,
  };
}

/** Stored JSON is checked on the way out too: what does not match is a bug, never sent. */
function parseStored<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new InternalError('Something went wrong.', { cause: result.error });
  return result.data;
}

/** Menu pages first in menu order, then the others by path. */
export function menuOrder(a: PageRow, b: PageRow): number {
  if (a.menuOrder !== null && b.menuOrder !== null) return a.menuOrder - b.menuOrder;
  if (a.menuOrder !== null) return -1;
  if (b.menuOrder !== null) return 1;
  return a.path.localeCompare(b.path);
}

// ---- The draft version ----------------------------------------------------------------------------------------------

export const draftChanged = (draftVersion: number) =>
  new ConflictError('Somebody else changed this site. Load it again to see their change.', {
    details: { reason: 'draft_changed', draftVersion },
  });

/**
 * Raises the site's draft version from `expected`, in the same transaction as the change (review W8). Another version
 * now: 409 `draft_changed` with the current one. No such site in this business: 404.
 */
export async function bumpDraft(tx: Db, siteId: string, expected: number): Promise<number> {
  const updated = await tx.site.updateMany({
    where: { id: siteId, deletedAt: null, draftVersion: expected },
    data: { draftVersion: { increment: 1 } },
  });
  if (updated.count === 1) return expected + 1;
  const site = await tx.site.findFirst({
    where: { id: siteId, deletedAt: null },
    select: { draftVersion: true },
  });
  if (site === null) throw new NotFoundError();
  throw draftChanged(site.draftVersion);
}

export async function siteOrNotFound(tx: Db, siteId: string): Promise<SiteRow> {
  const site = await tx.site.findFirst({ where: { id: siteId, deletedAt: null } });
  if (site === null) throw new NotFoundError();
  return site;
}

export async function pageOrNotFound(tx: Db, siteId: string, pageId: string): Promise<PageRow> {
  const page = await tx.sitePage.findFirst({ where: { id: pageId, siteId } });
  if (page === null) throw new NotFoundError();
  return page;
}

// ---- References ----------------------------------------------------------------------------------------------------

const refused = (path: string, message: string, reason: string) =>
  new ValidationError('The request is invalid.', {
    details: { issues: [{ path, code: reason, message }] },
  });

/**
 * Every picture is a ready image of this business's media library, and every form a form of this business. Another
 * business's ID looks like an unknown one: a validation error, never a hint (rule 4).
 */
export async function checkReferences(
  tx: Db,
  refs: { contents?: readonly SectionContent[]; mediaIds?: readonly string[] },
): Promise<void> {
  const contents = refs.contents ?? [];
  const mediaIds = [...new Set([...(refs.mediaIds ?? []), ...contents.flatMap(sectionMediaIds)])];
  if (mediaIds.length > 0) {
    const found = await tx.mediaAsset.findMany({
      where: { id: { in: mediaIds }, deletedAt: null, kind: 'image', status: 'ready' },
      select: { id: true },
    });
    const known = new Set(found.map((m) => m.id));
    const missing = mediaIds.find((id) => !known.has(id));
    if (missing !== undefined) {
      throw refused(
        'mediaId',
        'A picture is not in your media library, or is not ready yet.',
        'unknown_media',
      );
    }
  }
  const formIds = [
    ...new Set(contents.flatMap((c) => (c.type === 'contact_form' ? [c.formId] : []))),
  ];
  if (formIds.length > 0) {
    const found = await tx.form.findMany({
      where: { id: { in: formIds }, deletedAt: null },
      select: { id: true },
    });
    if (found.length !== formIds.length) {
      throw refused('formId', 'The form was not found. Choose one of your forms.', 'unknown_form');
    }
  }
}

/** The JSON of a page's sections stays under the limit (review "Suggestions"). */
export function checkPageSize(sections: readonly Section[]): void {
  if (sections.length > SITE_LIMITS.sectionsPerPage) {
    throw new ConflictError(`A page can have at most ${SITE_LIMITS.sectionsPerPage} sections.`, {
      details: { reason: 'section_limit_reached' },
    });
  }
  if (Buffer.byteLength(JSON.stringify(sections)) > SITE_LIMITS.pageBytes) {
    throw new ConflictError('This page is too large. Split it into two pages.', {
      details: { reason: 'page_too_large' },
    });
  }
}

/** Parses a section's content as the API stores it (defaults filled in). */
export const parseContent = (content: unknown): SectionContent =>
  sectionContentSchema.parse(content);

// ---- New sites ------------------------------------------------------------------------------------------------------

const DEFAULT_THEME: SiteTheme = {
  primaryColor: '#0f766e',
  accentColor: '#f59e0b',
  font: 'inter',
  logo: null,
};

/** A new site's theme and WhatsApp number from the Brain's accepted brand kit and contact details. */
export async function brainDefaults(
  tx: Pick<TenantTransaction, 'businessBrain'>,
): Promise<{ theme: SiteTheme; whatsappNumber: string | null }> {
  const brain = await tx.businessBrain.findFirst({ select: { fields: true } });
  const fields = readStoredBrainFields(brain?.fields);
  const colors = fields['brand.colors']?.value;
  const palette = Array.isArray(colors)
    ? colors.filter((c): c is string => typeof c === 'string' && /^#[0-9a-f]{6}$/.test(c))
    : [];
  const whatsapp = fields['contact.whatsapp']?.value ?? fields['contact.phone']?.value;
  return {
    theme: {
      ...DEFAULT_THEME,
      primaryColor: palette[0] ?? DEFAULT_THEME.primaryColor,
      accentColor: palette[1] ?? DEFAULT_THEME.accentColor,
    },
    whatsappNumber:
      typeof whatsapp === 'string' && /^\+[1-9]\d{6,14}$/.test(whatsapp) ? whatsapp : null,
  };
}

/** A slug from a name: `Sunrise Dental Care` → `sunrise-dental-care`; padded when too short. */
export function slugFrom(name: string): string {
  const base = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 34)
    .replace(/-+$/g, '');
  return base.length >= 3 ? base : `site-${base || 'new'}`.replace(/-+$/g, '');
}

export const emptySeo = () => ({ title: '', description: '', noIndex: false, shareImage: null });

export const pictureIdsOfTheme = (theme: SiteTheme) =>
  theme.logo === null ? [] : [theme.logo.mediaId];

export const pictureIdsOfSeo = (seo: { shareImage: DraftImage | null }) =>
  seo.shareImage === null ? [] : [seo.shareImage.mediaId];
