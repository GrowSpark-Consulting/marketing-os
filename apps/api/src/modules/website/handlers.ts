/**
 * Website module routes, day 23 (Week 4 plan; contracts modules/website/sites.ts, pages.ts): sites, pages, the menu, the
 * section editor and section templates. Every change of a site raises its draft version in the same transaction and is
 * written to the activity log with IDs only, never page text.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  addSectionRequestSchema,
  createPageRequestSchema,
  createSectionTemplateRequestSchema,
  createSiteRequestSchema,
  draftVersionQuerySchema,
  duplicatePageRequestSchema,
  duplicateSectionRequestSchema,
  sitePageListSchema,
  pagePathProblem,
  pageSchema,
  paginationQuerySchema,
  reorderSectionsRequestSchema,
  sectionTemplateListQuerySchema,
  sectionTemplateListSchema,
  sectionTemplateSchema,
  siteListSchema,
  siteSchema,
  SITE_LIMITS,
  updateNavigationRequestSchema,
  updatePageRequestSchema,
  updateSectionRequestSchema,
  updateSiteRequestSchema,
  type Section,
  type SectionTemplate,
} from '@marketing-os/contracts';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  getContext,
  recordActivity,
} from '@marketing-os/core';
import { runSerializable, type TenantTransaction } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { parseInput, sendJson, sendNoContent } from '../../http.js';
import { STARTER_TEMPLATES, starterTemplate } from './starter-templates.js';
import {
  brainDefaults,
  bumpDraft,
  checkPageSize,
  checkReferences,
  emptySeo,
  menuOrder,
  pageOrNotFound,
  pictureIdsOfSeo,
  pictureIdsOfTheme,
  sectionsOf,
  siteOrNotFound,
  slugFrom,
  toPage,
  toPageSummary,
  toSite,
  type Db,
  type PageRow,
} from './store.js';

const idParam = z.uuid();

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

const pathTaken = () =>
  new ConflictError('Another page of this site has this path.', {
    details: { reason: 'path_taken' },
  });

/** Runs a change; a unique violation on a page's path becomes 409 `path_taken`. */
async function change<T>(fn: (tx: TenantTransaction) => Promise<T>): Promise<T> {
  try {
    return await runSerializable(getContext().db, fn);
  } catch (error) {
    if (isUniqueViolation(error)) throw pathTaken();
    throw error;
  }
}

const siteEntity = (id: string) => ({ type: 'site', id });
const pageEntity = (id: string) => ({ type: 'site_page', id });

async function siteView(tx: Db, siteId: string) {
  const site = await siteOrNotFound(tx, siteId);
  const [pageCount, live] = await Promise.all([
    tx.sitePage.count({ where: { siteId } }),
    site.liveVersionId === null
      ? Promise.resolve(null)
      : tx.siteVersion.findFirst({
          where: { id: site.liveVersionId },
          select: { id: true, number: true, publishedAt: true, draftVersion: true },
        }),
  ]);
  return toSite(site, pageCount, live);
}

// ---- Sites ----------------------------------------------------------------------------------------------------------

export const listSitesHandler: RequestHandler = async (req, res) => {
  const query = parseInput(paginationQuerySchema, req.query);
  const db = getContext().db;
  const rows = await db.site.findMany({
    where: { deletedAt: null, ...(query.cursor === undefined ? {} : { id: { gt: query.cursor } }) },
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const data = await Promise.all(page.map((row) => siteView(db, row.id)));
  sendJson(res, siteListSchema, { data, nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null });
};

export const createSiteHandler: RequestHandler = async (req, res) => {
  const input = parseInput(createSiteRequestSchema, req.body);
  const ctx = getContext();
  const site = await change(async (tx) => {
    const count = await tx.site.count({ where: { deletedAt: null } });
    if (count >= SITE_LIMITS.sitesPerBusiness) {
      throw new ConflictError(
        `A business can have at most ${SITE_LIMITS.sitesPerBusiness} sites.`,
        {
          details: { reason: 'site_limit_reached' },
        },
      );
    }
    const defaults = await brainDefaults(tx);
    const id = randomUUIDv7();
    await tx.site.create({
      data: {
        id,
        businessId: ctx.requireBusinessId(),
        name: input.name,
        kind: input.kind,
        slug: input.slug ?? slugFrom(input.name),
        theme: defaults.theme,
        whatsappNumber: defaults.whatsappNumber,
        createdByUserId: ctx.userId ?? null,
      },
    });
    // Every site starts with a home page, so it can be published once it has sections.
    await tx.sitePage.create({
      data: {
        businessId: ctx.requireBusinessId(),
        siteId: id,
        path: '/',
        title: 'Home',
        kind: 'page',
        menuOrder: 0,
        seo: emptySeo(),
        sections: [],
      },
    });
    await recordActivity('site.created', siteEntity(id), null, { kind: input.kind }, tx);
    return siteView(tx, id);
  });
  sendJson(res, siteSchema, site, 201);
};

export const getSiteHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  sendJson(res, siteSchema, await siteView(getContext().db, siteId));
};

export const updateSiteHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const input = parseInput(updateSiteRequestSchema, req.body);
  const site = await change(async (tx) => {
    await siteOrNotFound(tx, siteId);
    if (input.theme !== undefined)
      await checkReferences(tx, { mediaIds: pictureIdsOfTheme(input.theme) });
    await bumpDraft(tx, siteId, input.draftVersion);
    await tx.site.updateMany({
      where: { id: siteId },
      data: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.slug === undefined ? {} : { slug: input.slug }),
        ...(input.theme === undefined ? {} : { theme: input.theme }),
        ...(input.tracking === undefined
          ? {}
          : { metaPixelId: input.tracking.metaPixelId, ga4Id: input.tracking.ga4Id }),
        ...(input.whatsapp === undefined
          ? {}
          : { whatsappNumber: input.whatsapp.number, whatsappMessage: input.whatsapp.message }),
      },
    });
    const changed = Object.keys(input).filter((key) => key !== 'draftVersion');
    await recordActivity('site.updated', siteEntity(siteId), null, { fields: changed }, tx);
    return siteView(tx, siteId);
  });
  sendJson(res, siteSchema, site);
};

export const deleteSiteHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  await change(async (tx) => {
    const site = await siteOrNotFound(tx, siteId);
    // After the lookup: another business's site is 404 whatever the query says.
    const { draftVersion } = parseInput(draftVersionQuerySchema, req.query);
    if (site.liveVersionId !== null) {
      throw new ConflictError('Take this site offline before you delete it.', {
        details: { reason: 'site_is_live' },
      });
    }
    await bumpDraft(tx, siteId, draftVersion);
    await tx.site.updateMany({ where: { id: siteId }, data: { deletedAt: new Date() } });
    await recordActivity('site.deleted', siteEntity(siteId), null, {}, tx);
  });
  sendNoContent(res);
};

// ---- Pages ----------------------------------------------------------------------------------------------------------

async function pageList(tx: Db, siteId: string) {
  const site = await siteOrNotFound(tx, siteId);
  const rows = (await tx.sitePage.findMany({ where: { siteId } })) as PageRow[];
  return {
    data: rows.sort(menuOrder).map(toPageSummary),
    nextCursor: null,
    siteDraftVersion: site.draftVersion,
  };
}

export const listPagesHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  sendJson(res, sitePageListSchema, await pageList(getContext().db, siteId));
};

export const getPageHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const pageId = parseInput(idParam, req.params.pageId);
  const db = getContext().db;
  const site = await siteOrNotFound(db, siteId);
  const page = await pageOrNotFound(db, siteId, pageId);
  sendJson(res, pageSchema, toPage(page, site.draftVersion));
};

async function nextMenuPlace(
  tx: Pick<TenantTransaction, 'sitePage'>,
  siteId: string,
): Promise<number> {
  const last = await tx.sitePage.findFirst({
    where: { siteId, menuOrder: { not: null } },
    orderBy: { menuOrder: 'desc' },
    select: { menuOrder: true },
  });
  return (last?.menuOrder ?? -1) + 1;
}

async function checkPageLimit(tx: Pick<TenantTransaction, 'sitePage'>, siteId: string) {
  if ((await tx.sitePage.count({ where: { siteId } })) >= SITE_LIMITS.pagesPerSite) {
    throw new ConflictError(`A site can have at most ${SITE_LIMITS.pagesPerSite} pages.`, {
      details: { reason: 'page_limit_reached' },
    });
  }
}

export const createPageHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const input = parseInput(createPageRequestSchema, req.body);
  const ctx = getContext();
  const page = await change(async (tx) => {
    await siteOrNotFound(tx, siteId);
    await checkPageLimit(tx, siteId);
    const version = await bumpDraft(tx, siteId, input.draftVersion);
    const inMenu = input.inMenu ?? input.kind === 'page';
    const row = await tx.sitePage.create({
      data: {
        businessId: ctx.requireBusinessId(),
        siteId,
        path: input.path,
        title: input.title,
        kind: input.kind,
        menuOrder: inMenu ? await nextMenuPlace(tx, siteId) : null,
        seo: emptySeo(),
        sections: [],
      },
    });
    await recordActivity(
      'site.page_created',
      pageEntity(row.id),
      null,
      { siteId, kind: input.kind },
      tx,
    );
    return toPage(row, version);
  });
  sendJson(res, pageSchema, page, 201);
};

export const updatePageHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const pageId = parseInput(idParam, req.params.pageId);
  const input = parseInput(updatePageRequestSchema, req.body);
  const page = await change(async (tx) => {
    await siteOrNotFound(tx, siteId);
    const existing = await pageOrNotFound(tx, siteId, pageId);
    if (input.path !== undefined) {
      const problem = pagePathProblem(input.path, existing.kind);
      if (problem !== null) {
        throw new ValidationError('The request is invalid.', {
          details: { issues: [{ path: 'path', code: 'reserved_path', message: problem }] },
        });
      }
      if (existing.path === '/' && input.path !== '/') {
        throw new ValidationError('The request is invalid.', {
          details: {
            issues: [{ path: 'path', code: 'home_page', message: 'The home page stays at "/".' }],
          },
        });
      }
    }
    if (input.seo !== undefined)
      await checkReferences(tx, { mediaIds: pictureIdsOfSeo(input.seo) });
    const version = await bumpDraft(tx, siteId, input.draftVersion);
    const row = await tx.sitePage.update({
      where: { id: pageId },
      data: {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.path === undefined ? {} : { path: input.path }),
        ...(input.hidden === undefined ? {} : { hidden: input.hidden }),
        ...(input.seo === undefined ? {} : { seo: input.seo }),
        ...(input.whatsappMessage === undefined ? {} : { whatsappMessage: input.whatsappMessage }),
      },
    });
    const changed = Object.keys(input).filter((key) => key !== 'draftVersion');
    await recordActivity(
      'site.page_updated',
      pageEntity(pageId),
      null,
      { siteId, fields: changed },
      tx,
    );
    return toPage(row, version);
  });
  sendJson(res, pageSchema, page);
};

export const duplicatePageHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const pageId = parseInput(idParam, req.params.pageId);
  const input = parseInput(duplicatePageRequestSchema, req.body);
  const ctx = getContext();
  const page = await change(async (tx) => {
    await siteOrNotFound(tx, siteId);
    const source = await pageOrNotFound(tx, siteId, pageId);
    const problem = pagePathProblem(input.path, source.kind);
    if (problem !== null) {
      throw new ValidationError('The request is invalid.', {
        details: { issues: [{ path: 'path', code: 'reserved_path', message: problem }] },
      });
    }
    await checkPageLimit(tx, siteId);
    const version = await bumpDraft(tx, siteId, input.draftVersion);
    // New section IDs, so a section is never in two pages under one ID.
    const sections = sectionsOf(source).map((s) => ({ ...s, id: randomUUIDv7() }));
    const row = await tx.sitePage.create({
      data: {
        businessId: ctx.requireBusinessId(),
        siteId,
        path: input.path,
        title: input.title,
        kind: source.kind,
        hidden: source.hidden,
        menuOrder: null,
        seo: source.seo ?? emptySeo(),
        whatsappMessage: source.whatsappMessage,
        sections,
      },
    });
    await recordActivity(
      'site.page_created',
      pageEntity(row.id),
      null,
      { siteId, copiedFrom: pageId },
      tx,
    );
    return toPage(row, version);
  });
  sendJson(res, pageSchema, page, 201);
};

export const deletePageHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const pageId = parseInput(idParam, req.params.pageId);
  await change(async (tx) => {
    await siteOrNotFound(tx, siteId);
    const page = await pageOrNotFound(tx, siteId, pageId);
    const { draftVersion } = parseInput(draftVersionQuerySchema, req.query);
    if (page.path === '/') {
      throw new ConflictError('The home page cannot be deleted. Hide it or change its sections.', {
        details: { reason: 'home_page' },
      });
    }
    await bumpDraft(tx, siteId, draftVersion);
    await tx.sitePage.deleteMany({ where: { id: pageId, siteId } });
    await recordActivity('site.page_deleted', pageEntity(pageId), null, { siteId }, tx);
  });
  sendNoContent(res);
};

export const updateNavigationHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const input = parseInput(updateNavigationRequestSchema, req.body);
  const list = await change(async (tx) => {
    await siteOrNotFound(tx, siteId);
    const found = await tx.sitePage.findMany({
      where: { siteId, id: { in: input.pageIds } },
      select: { id: true },
    });
    if (found.length !== input.pageIds.length) throw new NotFoundError();
    await bumpDraft(tx, siteId, input.draftVersion);
    await tx.sitePage.updateMany({ where: { siteId }, data: { menuOrder: null } });
    for (const [index, id] of input.pageIds.entries()) {
      await tx.sitePage.updateMany({ where: { id, siteId }, data: { menuOrder: index } });
    }
    await recordActivity(
      'site.menu_updated',
      siteEntity(siteId),
      null,
      { pages: input.pageIds.length },
      tx,
    );
    return pageList(tx, siteId);
  });
  sendJson(res, sitePageListSchema, list);
};

// ---- Sections -------------------------------------------------------------------------------------------------------

/** Loads the page, applies `edit` to its sections, checks and saves them, raises the draft and logs `action`. */
async function editSections(
  req: Parameters<RequestHandler>[0],
  /** A number, or read after the lookups (a DELETE's query), so another business's IDs are 404 first. */
  draftVersion: number | (() => number),
  action: string,
  edit: (
    sections: Section[],
    tx: TenantTransaction,
  ) => Promise<{ sections: Section[]; sectionId: string | null }>,
) {
  const siteId = parseInput(idParam, req.params.siteId);
  const pageId = parseInput(idParam, req.params.pageId);
  return change(async (tx) => {
    await siteOrNotFound(tx, siteId);
    const page = await pageOrNotFound(tx, siteId, pageId);
    const expected = typeof draftVersion === 'number' ? draftVersion : draftVersion();
    const result = await edit(sectionsOf(page), tx);
    checkPageSize(result.sections);
    const version = await bumpDraft(tx, siteId, expected);
    const row = await tx.sitePage.update({
      where: { id: pageId },
      data: { sections: result.sections },
    });
    await recordActivity(
      action,
      pageEntity(pageId),
      null,
      { siteId, ...(result.sectionId === null ? {} : { sectionId: result.sectionId }) },
      tx,
    );
    return toPage(row, version);
  });
}

function sectionIndex(sections: readonly Section[], sectionId: string): number {
  const index = sections.findIndex((s) => s.id === sectionId);
  if (index === -1) throw new NotFoundError();
  return index;
}

async function templateContent(
  tx: Pick<TenantTransaction, 'sectionTemplate'>,
  templateId: string,
): Promise<SectionTemplate['content']> {
  const starter = starterTemplate(templateId);
  if (starter !== null) return starter.content;
  const row = await tx.sectionTemplate.findFirst({ where: { id: templateId } });
  if (row === null) throw new NotFoundError();
  return sectionTemplateSchema.shape.content.parse(row.content);
}

export const addSectionHandler: RequestHandler = async (req, res) => {
  const input = parseInput(addSectionRequestSchema, req.body);
  const page = await editSections(
    req,
    input.draftVersion,
    'site.section_added',
    async (sections, tx) => {
      const content = input.content ?? (await templateContent(tx, input.templateId ?? ''));
      await checkReferences(tx, { contents: [content] });
      const section: Section = { id: randomUUIDv7(), hidden: false, content };
      const at = Math.min(input.position ?? sections.length, sections.length);
      return {
        sections: [...sections.slice(0, at), section, ...sections.slice(at)],
        sectionId: section.id,
      };
    },
  );
  sendJson(res, pageSchema, page, 201);
};

export const updateSectionHandler: RequestHandler = async (req, res) => {
  const sectionId = parseInput(idParam, req.params.sectionId);
  const input = parseInput(updateSectionRequestSchema, req.body);
  const page = await editSections(
    req,
    input.draftVersion,
    'site.section_updated',
    async (sections, tx) => {
      const index = sectionIndex(sections, sectionId);
      const current = sections[index] as Section;
      if (input.content !== undefined) {
        if (input.content.type !== current.content.type) {
          throw new ValidationError('The request is invalid.', {
            details: {
              issues: [
                {
                  path: 'content.type',
                  code: 'type_changed',
                  message: 'A section keeps its type. Add a new section.',
                },
              ],
            },
          });
        }
        await checkReferences(tx, { contents: [input.content] });
      }
      const next: Section = {
        ...current,
        ...(input.content === undefined ? {} : { content: input.content }),
        ...(input.hidden === undefined ? {} : { hidden: input.hidden }),
      };
      return { sections: sections.map((s, i) => (i === index ? next : s)), sectionId };
    },
  );
  sendJson(res, pageSchema, page);
};

export const duplicateSectionHandler: RequestHandler = async (req, res) => {
  const sectionId = parseInput(idParam, req.params.sectionId);
  const input = parseInput(duplicateSectionRequestSchema, req.body);
  const page = await editSections(req, input.draftVersion, 'site.section_added', (sections) => {
    const index = sectionIndex(sections, sectionId);
    const copy: Section = { ...(sections[index] as Section), id: randomUUIDv7() };
    return Promise.resolve({
      sections: [...sections.slice(0, index + 1), copy, ...sections.slice(index + 1)],
      sectionId: copy.id,
    });
  });
  sendJson(res, pageSchema, page, 201);
};

export const reorderSectionsHandler: RequestHandler = async (req, res) => {
  const input = parseInput(reorderSectionsRequestSchema, req.body);
  const page = await editSections(
    req,
    input.draftVersion,
    'site.sections_reordered',
    (sections) => {
      const same =
        input.sectionIds.length === sections.length &&
        sections.every((s) => input.sectionIds.includes(s.id));
      if (!same) {
        throw new ValidationError('The request is invalid.', {
          details: {
            issues: [
              {
                path: 'sectionIds',
                code: 'not_all_sections',
                message: 'List every section of the page once.',
              },
            ],
          },
        });
      }
      const byId = new Map(sections.map((s) => [s.id, s]));
      return Promise.resolve({
        sections: input.sectionIds.map((id) => byId.get(id) as Section),
        sectionId: null,
      });
    },
  );
  sendJson(res, pageSchema, page);
};

export const deleteSectionHandler: RequestHandler = async (req, res) => {
  const sectionId = parseInput(idParam, req.params.sectionId);
  const draftVersion = () => parseInput(draftVersionQuerySchema, req.query).draftVersion;
  const page = await editSections(req, draftVersion, 'site.section_deleted', (sections) => {
    sectionIndex(sections, sectionId);
    return Promise.resolve({ sections: sections.filter((s) => s.id !== sectionId), sectionId });
  });
  sendJson(res, pageSchema, page);
};

// ---- Section templates ----------------------------------------------------------------------------------------------

const toTemplate = (row: {
  id: string;
  name: string;
  content: unknown;
  createdAt: Date;
}): SectionTemplate => {
  const content = sectionTemplateSchema.shape.content.parse(row.content);
  return {
    id: row.id,
    name: row.name,
    source: 'business',
    type: content.type,
    content,
    createdAt: row.createdAt.toISOString(),
  };
};

/** Our starter templates first (on the first page only), then the business's own, oldest first. */
export const listSectionTemplatesHandler: RequestHandler = async (req, res) => {
  const query = parseInput(sectionTemplateListQuerySchema, req.query);
  const rows = await getContext().db.sectionTemplate.findMany({
    where: {
      ...(query.type === undefined ? {} : { type: query.type }),
      ...(query.cursor === undefined ? {} : { id: { gt: query.cursor } }),
    },
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const starters =
    query.cursor === undefined
      ? STARTER_TEMPLATES.filter((t) => query.type === undefined || t.type === query.type)
      : [];
  sendJson(res, sectionTemplateListSchema, {
    data: [...starters, ...page.map(toTemplate)],
    nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
  });
};

export const createSectionTemplateHandler: RequestHandler = async (req, res) => {
  const input = parseInput(createSectionTemplateRequestSchema, req.body);
  const ctx = getContext();
  const template = await runSerializable(ctx.db, async (tx) => {
    let content = input.content;
    if (input.fromSection !== undefined) {
      const { siteId, pageId, sectionId } = input.fromSection;
      await siteOrNotFound(tx, siteId);
      const page = await pageOrNotFound(tx, siteId, pageId);
      const sections = sectionsOf(page);
      content = (sections[sectionIndex(sections, sectionId)] as Section).content;
    }
    if (content === undefined) throw new NotFoundError();
    await checkReferences(tx, { contents: [content] });
    const row = await tx.sectionTemplate.create({
      data: {
        businessId: ctx.requireBusinessId(),
        name: input.name,
        type: content.type,
        content,
        createdByUserId: ctx.userId ?? null,
      },
    });
    await recordActivity(
      'site.template_created',
      { type: 'section_template', id: row.id },
      null,
      { type: content.type },
      tx,
    );
    return toTemplate(row);
  });
  sendJson(res, sectionTemplateSchema, template, 201);
};

export const deleteSectionTemplateHandler: RequestHandler = async (req, res) => {
  const templateId = parseInput(idParam, req.params.templateId);
  await runSerializable(getContext().db, async (tx) => {
    const deleted = await tx.sectionTemplate.deleteMany({ where: { id: templateId } });
    if (deleted.count === 0) throw new NotFoundError();
    await recordActivity(
      'site.template_deleted',
      { type: 'section_template', id: templateId },
      null,
      {},
      tx,
    );
  });
  sendNoContent(res);
};
