/**
 * Website module routes, days 23 to 26 (contracts modules/website/sites.ts, pages.ts, publishing.ts, domains.ts): sites,
 * pages, the menu, the section editor, section templates, AI generation, Write with AI, publishing and domains. Every change sends the site's draft version; 409 `draft_changed` means somebody else
 * saved since.
 */
import {
  siteDomainListSchema,
  siteDomainSchema,
  type AddDomainRequest,
  type DomainGoLiveRequest,
  type SiteDomain,
  type SiteDomainList,
  type UpdateDomainRequest,
  actionResultSchema,
  siteVersionListSchema,
  type ActionResult,
  type PublishSiteRequest,
  type RollbackSiteRequest,
  type SiteVersionList,
  siteGenerationSchema,
  writeSectionWithAiResponseSchema,
  type GenerateSiteRequest,
  type SiteGeneration,
  type WriteSectionWithAiRequest,
  type WriteSectionWithAiResponse,
  pageSchema,
  sectionTemplateListSchema,
  sectionTemplateSchema,
  siteListSchema,
  sitePageListSchema,
  siteSchema,
  type AddSectionRequest,
  type CreatePageRequest,
  type CreateSectionTemplateRequest,
  type CreateSiteRequest,
  type DuplicatePageRequest,
  type Page,
  type ReorderSectionsRequest,
  type SectionTemplate,
  type SectionType,
  type Site,
  type SitePageList,
  type UpdateNavigationRequest,
  type UpdatePageRequest,
  type UpdateSectionRequest,
  type UpdateSiteRequest,
  formListSchema,
  publishedPageLinkListSchema,
  type PublishedPageLinkList,
  formSchema,
  formSubmissionListSchema,
  type CreateFormRequest,
  type Form,
  type FormList,
  type FormSubmissionList,
  type UpdateFormRequest,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken } from './client';

const enc = encodeURIComponent;
const base = (businessId: string) => `/businesses/${enc(businessId)}`;
const formPath = (businessId: string, formId: string) => `${base(businessId)}/forms/${enc(formId)}`;
const sitePath = (businessId: string, siteId: string) => `${base(businessId)}/sites/${enc(siteId)}`;
const pagePath = (businessId: string, siteId: string, pageId: string) =>
  `${sitePath(businessId, siteId)}/pages/${enc(pageId)}`;
const domainsPath = (businessId: string, siteId: string) =>
  `${sitePath(businessId, siteId)}/domains`;
const domainPath = (businessId: string, siteId: string, domainId: string) =>
  `${domainsPath(businessId, siteId)}/${enc(domainId)}`;
const sectionsPath = (businessId: string, siteId: string, pageId: string) =>
  `${pagePath(businessId, siteId, pageId)}/sections`;

export function createWebsiteEndpoints(getToken: GetToken) {
  return {
    listSites: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        path: `${base(businessId)}/sites`,
        method: 'GET',
        query: { limit: 100 },
        schema: siteListSchema,
        ...(signal ? { signal } : {}),
      }),

    createSite: (
      businessId: string,
      body: CreateSiteRequest,
      idempotencyKey: string,
    ): Promise<Site> =>
      apiRequest(getToken, {
        path: `${base(businessId)}/sites`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: siteSchema,
      }),

    getSite: (businessId: string, siteId: string, signal?: AbortSignal): Promise<Site> =>
      apiRequest(getToken, {
        path: sitePath(businessId, siteId),
        method: 'GET',
        schema: siteSchema,
        ...(signal ? { signal } : {}),
      }),

    updateSite: (businessId: string, siteId: string, body: UpdateSiteRequest): Promise<Site> =>
      apiRequest(getToken, {
        path: sitePath(businessId, siteId),
        method: 'PATCH',
        body,
        schema: siteSchema,
      }),

    listPages: (businessId: string, siteId: string, signal?: AbortSignal): Promise<SitePageList> =>
      apiRequest(getToken, {
        path: `${sitePath(businessId, siteId)}/pages`,
        method: 'GET',
        schema: sitePageListSchema,
        ...(signal ? { signal } : {}),
      }),

    createPage: (
      businessId: string,
      siteId: string,
      body: CreatePageRequest,
      idempotencyKey: string,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: `${sitePath(businessId, siteId)}/pages`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: pageSchema,
      }),

    getPage: (
      businessId: string,
      siteId: string,
      pageId: string,
      signal?: AbortSignal,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: pagePath(businessId, siteId, pageId),
        method: 'GET',
        schema: pageSchema,
        ...(signal ? { signal } : {}),
      }),

    updatePage: (
      businessId: string,
      siteId: string,
      pageId: string,
      body: UpdatePageRequest,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: pagePath(businessId, siteId, pageId),
        method: 'PATCH',
        body,
        schema: pageSchema,
      }),

    duplicatePage: (
      businessId: string,
      siteId: string,
      pageId: string,
      body: DuplicatePageRequest,
      idempotencyKey: string,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: `${pagePath(businessId, siteId, pageId)}/duplicate`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: pageSchema,
      }),

    deletePage: (
      businessId: string,
      siteId: string,
      pageId: string,
      draftVersion: number,
    ): Promise<void> =>
      apiRequest(getToken, {
        path: pagePath(businessId, siteId, pageId),
        method: 'DELETE',
        query: { draftVersion },
        schema: undefined,
      }),

    updateNavigation: (
      businessId: string,
      siteId: string,
      body: UpdateNavigationRequest,
    ): Promise<SitePageList> =>
      apiRequest(getToken, {
        path: `${sitePath(businessId, siteId)}/navigation`,
        method: 'PUT',
        body,
        schema: sitePageListSchema,
      }),

    addSection: (
      businessId: string,
      siteId: string,
      pageId: string,
      body: AddSectionRequest,
      idempotencyKey: string,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: sectionsPath(businessId, siteId, pageId),
        method: 'POST',
        body,
        idempotencyKey,
        schema: pageSchema,
      }),

    updateSection: (
      businessId: string,
      siteId: string,
      pageId: string,
      sectionId: string,
      body: UpdateSectionRequest,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: `${sectionsPath(businessId, siteId, pageId)}/${enc(sectionId)}`,
        method: 'PATCH',
        body,
        schema: pageSchema,
      }),

    duplicateSection: (
      businessId: string,
      siteId: string,
      pageId: string,
      sectionId: string,
      draftVersion: number,
      idempotencyKey: string,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: `${sectionsPath(businessId, siteId, pageId)}/${enc(sectionId)}/duplicate`,
        method: 'POST',
        body: { draftVersion },
        idempotencyKey,
        schema: pageSchema,
      }),

    reorderSections: (
      businessId: string,
      siteId: string,
      pageId: string,
      body: ReorderSectionsRequest,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: `${sectionsPath(businessId, siteId, pageId)}/order`,
        method: 'PUT',
        body,
        schema: pageSchema,
      }),

    deleteSection: (
      businessId: string,
      siteId: string,
      pageId: string,
      sectionId: string,
      draftVersion: number,
    ): Promise<Page> =>
      apiRequest(getToken, {
        path: `${sectionsPath(businessId, siteId, pageId)}/${enc(sectionId)}`,
        method: 'DELETE',
        query: { draftVersion },
        schema: pageSchema,
      }),

    listTemplates: (businessId: string, type?: SectionType) =>
      apiRequest(getToken, {
        path: `${base(businessId)}/section-templates`,
        method: 'GET',
        query: { type, limit: 100 },
        schema: sectionTemplateListSchema,
      }),

    createTemplate: (
      businessId: string,
      body: CreateSectionTemplateRequest,
      idempotencyKey: string,
    ): Promise<SectionTemplate> =>
      apiRequest(getToken, {
        path: `${base(businessId)}/section-templates`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: sectionTemplateSchema,
      }),

    /** 428 AI_CONFIRM_REQUIRED with the estimate until `confirmed: true`. */
    generateSite: (
      businessId: string,
      siteId: string,
      body: GenerateSiteRequest,
      idempotencyKey: string,
    ): Promise<SiteGeneration> =>
      apiRequest(getToken, {
        path: `${sitePath(businessId, siteId)}/generate`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: siteGenerationSchema,
      }),

    getGeneration: (
      businessId: string,
      siteId: string,
      signal?: AbortSignal,
    ): Promise<SiteGeneration> =>
      apiRequest(getToken, {
        path: `${sitePath(businessId, siteId)}/generation`,
        method: 'GET',
        schema: siteGenerationSchema,
        ...(signal ? { signal } : {}),
      }),

    /** A proposal only: nothing is saved until the section is updated with it. */
    writeSectionWithAi: (
      businessId: string,
      siteId: string,
      pageId: string,
      sectionId: string,
      body: WriteSectionWithAiRequest,
    ): Promise<WriteSectionWithAiResponse> =>
      apiRequest(getToken, {
        path: `${sectionsPath(businessId, siteId, pageId)}/${enc(sectionId)}/write-with-ai`,
        method: 'POST',
        body,
        schema: writeSectionWithAiResponseSchema,
      }),

    /** Owner or Admin: 409 `confirmation_required` with the summary until `confirm` and `summaryVersion` are sent. */
    publishSite: (
      businessId: string,
      siteId: string,
      body: PublishSiteRequest,
      idempotencyKey: string,
    ): Promise<ActionResult> =>
      apiRequest(getToken, {
        path: `${sitePath(businessId, siteId)}/publish`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: actionResultSchema,
      }),

    listVersions: (
      businessId: string,
      siteId: string,
      signal?: AbortSignal,
    ): Promise<SiteVersionList> =>
      apiRequest(getToken, {
        path: `${sitePath(businessId, siteId)}/versions`,
        method: 'GET',
        query: { limit: 100 },
        schema: siteVersionListSchema,
        ...(signal ? { signal } : {}),
      }),

    rollbackSite: (
      businessId: string,
      siteId: string,
      versionId: string,
      body: RollbackSiteRequest,
      idempotencyKey: string,
    ): Promise<ActionResult> =>
      apiRequest(getToken, {
        path: `${sitePath(businessId, siteId)}/versions/${enc(versionId)}/rollback`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: actionResultSchema,
      }),

    // ---- Domains (day 26; contracts modules/website/domains.ts) -----------------------------------
    listDomains: (
      businessId: string,
      siteId: string,
      signal?: AbortSignal,
    ): Promise<SiteDomainList> =>
      apiRequest(getToken, {
        path: domainsPath(businessId, siteId),
        method: 'GET',
        schema: siteDomainListSchema,
        ...(signal ? { signal } : {}),
      }),

    addDomain: (
      businessId: string,
      siteId: string,
      body: AddDomainRequest,
      idempotencyKey: string,
    ): Promise<SiteDomain> =>
      apiRequest(getToken, {
        path: domainsPath(businessId, siteId),
        method: 'POST',
        body,
        idempotencyKey,
        schema: siteDomainSchema,
      }),

    updateDomain: (
      businessId: string,
      siteId: string,
      domainId: string,
      body: UpdateDomainRequest,
    ): Promise<SiteDomain> =>
      apiRequest(getToken, {
        path: domainPath(businessId, siteId, domainId),
        method: 'PATCH',
        body,
        schema: siteDomainSchema,
      }),

    checkDomain: (businessId: string, siteId: string, domainId: string): Promise<SiteDomain> =>
      apiRequest(getToken, {
        path: `${domainPath(businessId, siteId, domainId)}/check`,
        method: 'POST',
        body: {},
        schema: siteDomainSchema,
      }),

    goLiveDomain: (
      businessId: string,
      siteId: string,
      domainId: string,
      body: DomainGoLiveRequest,
      idempotencyKey: string,
    ): Promise<ActionResult> =>
      apiRequest(getToken, {
        path: `${domainPath(businessId, siteId, domainId)}/go-live`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: actionResultSchema,
      }),

    deleteDomain: (businessId: string, siteId: string, domainId: string): Promise<void> =>
      apiRequest(getToken, {
        path: domainPath(businessId, siteId, domainId),
        method: 'DELETE',
        schema: undefined,
      }),

    // Day 27: the pages visitors can open now; by default the landing and campaign pages, for the ad wizard.
    listPublishedPages: (
      businessId: string,
      kind: 'offers' | 'all' = 'offers',
      signal?: AbortSignal,
    ): Promise<PublishedPageLinkList> =>
      apiRequest(getToken, {
        path: `${base(businessId)}/published-pages`,
        method: 'GET',
        query: { kind },
        schema: publishedPageLinkListSchema,
        ...(signal ? { signal } : {}),
      }),

    // Day 27: forms of contact form sections.
    listForms: (businessId: string, signal?: AbortSignal): Promise<FormList> =>
      apiRequest(getToken, {
        path: `${base(businessId)}/forms`,
        method: 'GET',
        query: { limit: 100 },
        schema: formListSchema,
        ...(signal ? { signal } : {}),
      }),

    createForm: (
      businessId: string,
      body: CreateFormRequest,
      idempotencyKey: string,
    ): Promise<Form> =>
      apiRequest(getToken, {
        path: `${base(businessId)}/forms`,
        method: 'POST',
        body,
        idempotencyKey,
        schema: formSchema,
      }),

    getForm: (businessId: string, formId: string, signal?: AbortSignal): Promise<Form> =>
      apiRequest(getToken, {
        path: formPath(businessId, formId),
        method: 'GET',
        schema: formSchema,
        ...(signal ? { signal } : {}),
      }),

    updateForm: (businessId: string, formId: string, body: UpdateFormRequest): Promise<Form> =>
      apiRequest(getToken, {
        path: formPath(businessId, formId),
        method: 'PATCH',
        body,
        schema: formSchema,
      }),

    deleteForm: (businessId: string, formId: string, version: number): Promise<void> =>
      apiRequest(getToken, {
        path: formPath(businessId, formId),
        method: 'DELETE',
        query: { version },
        schema: undefined,
      }),

    listFormSubmissions: (
      businessId: string,
      formId: string,
      cursor?: string,
      signal?: AbortSignal,
    ): Promise<FormSubmissionList> =>
      apiRequest(getToken, {
        path: `${formPath(businessId, formId)}/submissions`,
        method: 'GET',
        query: { limit: 50, ...(cursor === undefined ? {} : { cursor }) },
        schema: formSubmissionListSchema,
        ...(signal ? { signal } : {}),
      }),
  };
}

export type WebsiteEndpoints = ReturnType<typeof createWebsiteEndpoints>;
