/**
 * MSW handlers for the website routes (contracts modules/website: sites.ts, pages.ts, publishing.ts, domains.ts). Kept
 * in memory per business. Domains (day 26): each "Check now" moves a new domain one step, first DNS, then the
 * certificate, as if the records had been set; going live is at once (the mock has no worker).
 */
import {
  FORM_LIMITS,
  createFormRequestSchema,
  formConsentText,
  formListSchema,
  publishedPageLinkListSchema,
  formSchema,
  formSubmissionListSchema,
  updateFormRequestSchema,
  type ConsentChannel,
  type Form,
  type FormSubmission,
  DOMAIN_MODE_OPTIONS,
  RECOMMENDED_DOMAIN_MODES,
  addDomainRequestSchema,
  domainGoLiveRequestSchema,
  domainNotReadyReason,
  domainRewriteRules,
  siteDomainListSchema,
  siteDomainSchema,
  updateDomainRequestSchema,
  type DnsRecord,
  type DomainMode,
  type SiteDomain,
  SITE_LIMITS,
  addSectionRequestSchema,
  actionResultSchema,
  publishSiteRequestSchema,
  rollbackSiteRequestSchema,
  siteVersionListSchema,
  fromAiSection,
  generateSiteRequestSchema,
  isAiWritableSection,
  planGeneratedPages,
  siteGenerationSchema,
  toAiSectionText,
  writeSectionWithAiRequestSchema,
  writeSectionWithAiResponseSchema,
  createPageRequestSchema,
  createSectionTemplateRequestSchema,
  createSiteRequestSchema,
  draftVersionQuerySchema,
  duplicatePageRequestSchema,
  duplicateSectionRequestSchema,
  pagePathProblem,
  pageSchema,
  reorderSectionsRequestSchema,
  sectionContentSchema,
  sectionTemplateListQuerySchema,
  sectionTemplateListSchema,
  sectionTemplateSchema,
  siteListSchema,
  sitePageListSchema,
  siteSchema,
  updateNavigationRequestSchema,
  updatePageRequestSchema,
  updateSectionRequestSchema,
  updateSiteRequestSchema,
  type Page,
  type PageSummary,
  type SiteGeneration,
  type SiteVersion,
  type Section,
  type SectionTemplate,
  type Site,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import { estimateFor, getMockAi } from './ai';
import { getMockDb, uuidv7 } from './db';
import {
  MockApiError,
  conflict,
  handle,
  noContent,
  notFound,
  ok,
  parseInput,
  readBody,
} from './respond';

const BUSINESS = `${API_BASE_URL}/api/v1/businesses/:businessId`;
const SITE = `${BUSINESS}/sites/:siteId`;
const PAGE = `${SITE}/pages/:pageId`;
const PLATFORM_DOMAIN = 'sites.localhost';

type StoredPage = Omit<Page, 'siteDraftVersion' | 'sectionCount'>;
type MockGeneration = SiteGeneration & {
  siteId: string;
  replaceExisting: boolean;
  applied: boolean;
};
type MockVersion = SiteVersion & { siteId: string; pages: { path: string; title: string }[] };
type MockDomain = SiteDomain & { checks: number };
type StoredForm = Omit<Form, 'usedOn' | 'submissionCount' | 'consents'> & {
  consentChannels: ConsentChannel[];
  deleted: boolean;
};
type State = {
  forms: StoredForm[];
  submissions: FormSubmission[];
  domains: MockDomain[];
  versions: MockVersion[];
  sites: Site[];
  pages: StoredPage[];
  templates: SectionTemplate[];
  generations: MockGeneration[];
};

/** How long the mock AI takes per page, so the screen shows its progress. */
export const MOCK_GENERATION_TIMING = { perPageMs: 800 };

const states = new Map<string, State>();
const now = () => new Date().toISOString();
const queryOf = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);

/** The ready-made templates every business sees first. */
const STARTERS: readonly SectionTemplate[] = [
  {
    id: '019b7400-0000-7000-8000-000000000001',
    name: 'Welcome banner',
    source: 'starter',
    type: 'hero',
    content: sectionContentSchema.parse({
      type: 'hero',
      version: 1,
      heading: 'Welcome to our clinic',
      subheading: 'Care you can trust, close to home.',
      primaryButton: { label: 'Book a visit', href: '/contact' },
    }),
    createdAt: '2026-12-31T00:00:00.000Z',
  },
  {
    id: '019b7400-0000-7000-8000-000000000002',
    name: 'Questions people ask',
    source: 'starter',
    type: 'faq',
    content: sectionContentSchema.parse({
      type: 'faq',
      version: 1,
      heading: 'Questions people ask',
      items: [
        {
          question: 'Do I need an appointment?',
          answer: [
            {
              type: 'paragraph',
              children: [
                { type: 'text', text: 'Walk-ins are welcome, but booking saves you a wait.' },
              ],
            },
          ],
        },
      ],
    }),
    createdAt: '2026-12-31T00:00:00.000Z',
  },
];

function stateOf(businessId: string): State {
  let state = states.get(businessId);
  if (state === undefined) {
    state = { forms: [], submissions: [], domains: [], versions: [], sites: [], pages: [], templates: [], generations: [] };
    states.set(businessId, state);
  }
  return state;
}

export function resetMockWebsite(): void {
  states.clear();
}

/** Puts submissions in a business's mock state, for tests and the local preview. */
export function seedMockFormSubmissions(businessId: string, submissions: FormSubmission[]): void {
  stateOf(businessId).submissions.unshift(...submissions);
}

function formView(state: State, businessName: string, form: StoredForm): Form {
  const { consentChannels, deleted: _deleted, ...rest } = form;
  const usedOn = state.pages.flatMap((page) =>
    page.sections.some((s) => s.content.type === 'contact_form' && s.content.formId === form.id)
      ? [{ siteId: page.siteId, pageId: page.id, path: page.path }]
      : [],
  );
  return {
    ...rest,
    consents: consentChannels.map((channel) => ({
      channel,
      wording: formConsentText(channel, businessName),
    })),
    usedOn,
    submissionCount: state.submissions.filter((s) => s.formId === form.id).length,
  };
}

function formOf(state: State, formId: string): StoredForm {
  const form = state.forms.find((f) => f.id === formId && !f.deleted);
  if (form === undefined) throw notFound();
  return form;
}

function siteOf(state: State, siteId: string): Site {
  const site = state.sites.find((s) => s.id === siteId);
  if (site === undefined) throw notFound();
  return site;
}

function pageOf(state: State, siteId: string, pageId: string): StoredPage {
  const page = state.pages.find((p) => p.id === pageId && p.siteId === siteId);
  if (page === undefined) throw notFound();
  return page;
}

/** The draft version check and bump of every change (409 draft_changed, with the version now). */
function bump(site: Site, expected: number): void {
  if (site.draftVersion !== expected) {
    throw new MockApiError(409, 'CONFLICT', 'Somebody else changed this site. Load it again.', {
      reason: 'draft_changed',
      draftVersion: site.draftVersion,
    });
  }
  site.draftVersion += 1;
  site.updatedAt = now();
  if (site.published !== null) site.published.draftChanged = true;
}

const summaryOf = (page: StoredPage): PageSummary => ({
  id: page.id,
  siteId: page.siteId,
  path: page.path,
  title: page.title,
  kind: page.kind,
  hidden: page.hidden,
  menuOrder: page.menuOrder,
  sectionCount: page.sections.length,
  updatedAt: page.updatedAt,
});

const fullPage = (site: Site, page: StoredPage): Page => ({
  ...page,
  sectionCount: page.sections.length,
  siteDraftVersion: site.draftVersion,
});

function sitePages(state: State, siteId: string): StoredPage[] {
  const pages = state.pages.filter((p) => p.siteId === siteId);
  const menu = pages
    .filter((p) => p.menuOrder !== null)
    .sort((a, b) => (a.menuOrder ?? 0) - (b.menuOrder ?? 0));
  const rest = pages
    .filter((p) => p.menuOrder === null)
    .sort((a, b) => a.path.localeCompare(b.path));
  return [...menu, ...rest];
}

function withCounts(state: State, site: Site): Site {
  return { ...site, pageCount: state.pages.filter((p) => p.siteId === site.id).length };
}

function newPage(
  siteId: string,
  title: string,
  path: string,
  kind: StoredPage['kind'],
  menuOrder: number | null,
): StoredPage {
  return {
    id: uuidv7(),
    siteId,
    path,
    title,
    kind,
    hidden: false,
    menuOrder,
    updatedAt: now(),
    seo: { title: '', description: '', noIndex: false, shareImage: null },
    whatsappMessage: null,
    sections: [],
  };
}

function checkPath(
  state: State,
  siteId: string,
  path: string,
  kind: StoredPage['kind'],
  except?: string,
): void {
  const problem = pagePathProblem(path, kind);
  if (problem !== null) {
    throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
      issues: [{ path: 'path', code: 'custom', message: problem }],
    });
  }
  if (state.pages.some((p) => p.siteId === siteId && p.path === path && p.id !== except)) {
    throw conflict('path_taken', 'Another page of this site has this address.');
  }
}

function nextMenuOrder(state: State, siteId: string): number {
  const orders = state.pages
    .filter((p) => p.siteId === siteId && p.menuOrder !== null)
    .map((p) => p.menuOrder ?? 0);
  return orders.length === 0 ? 0 : Math.max(...orders) + 1;
}

/** The signed-in member's business and its website state; `permission` checked when given. */
function open(
  request: Request,
  businessId: string,
  permission?: 'drafts.write' | 'business.settings',
) {
  const db = getMockDb();
  const auth = authenticate(request, db);
  const { role, business } = requireBusiness(db, auth, businessId);
  if (permission !== undefined) requirePermission(role, permission);
  return { db, auth, business, role, state: stateOf(business.id) };
}

/** The mock AI's progress: a page every `perPageMs`; when done, the pages are written into the draft once. */
function settleGeneration(state: State, generation: MockGeneration): SiteGeneration {
  const elapsed = Date.now() - Date.parse(generation.startedAt);
  const written = Math.min(
    generation.pagesPlanned,
    Math.floor(elapsed / MOCK_GENERATION_TIMING.perPageMs),
  );
  if (written < generation.pagesPlanned) {
    generation.state = written === 0 ? 'planning' : 'writing';
    generation.pagesWritten = written;
  } else if (!generation.applied) {
    generation.applied = true;
    const site = state.sites.find((s) => s.id === generation.siteId);
    if (site !== undefined) {
      for (const plan of planGeneratedPages([])) {
        const sections: Section[] = [
          {
            id: uuidv7(),
            hidden: false,
            content: sectionContentSchema.parse({
              type: 'hero',
              version: 1,
              heading: `${plan.title}: written by AI`,
              primaryButton: { label: 'Contact us', href: '/contact' },
            }),
          },
        ];
        const page = state.pages.find((p) => p.siteId === site.id && p.path === plan.path);
        if (page === undefined) {
          state.pages.push({
            ...newPage(site.id, plan.title, plan.path, 'page', nextMenuOrder(state, site.id)),
            sections,
          });
        } else if (generation.replaceExisting || page.sections.length === 0) {
          page.sections = sections;
        }
      }
      site.draftVersion += 1;
    }
    generation.state = 'done';
    generation.pagesWritten = generation.pagesPlanned;
    generation.creditsUsed = 100 * generation.pagesPlanned;
    generation.finishedAt = now();
  }
  const { siteId: _s, replaceExisting: _r, applied: _a, ...view } = generation;
  return view;
}

/** The summary an Owner or Admin confirms (D33); its version changes when anything in it changes. */
function goLiveSummary(
  site: Site,
  pages: { path: string; title: string }[],
  snapshot: { kind: 'draft' | 'published_version'; version: number },
  domain?: SiteDomain,
) {
  const body = {
    action: domain === undefined ? ('site.publish' as const) : ('domain.go_live' as const),
    siteName: site.name,
    pages,
    pageCount: pages.length,
    snapshot,
    firstPublish: domain === undefined && site.published === null,
    domains:
      domain === undefined
        ? [
            {
              domain: site.freeAddress.replace(/^https:\/\//, ''),
              modeLabel: 'Your free address',
              originAddress: null,
            },
          ]
        : [
            {
              domain: domain.domain,
              modeLabel: domain.modeLabel,
              originAddress: domain.mode === 'folder_proxy' ? domain.originHost : null,
            },
          ],
  };
  return { ...body, version: btoa(encodeURIComponent(JSON.stringify(body))).slice(0, 64) };
}

/** Publishes at once (the mock has no worker): a new version, live. */
function goLive(
  state: State,
  site: Site,
  pages: { path: string; title: string }[],
  from: MockVersion | null,
  userId: string,
) {
  const number = state.versions.filter((v) => v.siteId === site.id).length + 1;
  const version: MockVersion = {
    id: uuidv7(),
    siteId: site.id,
    pages,
    number,
    kind: from === null ? 'publish' : 'rollback',
    rolledBackFrom: from?.number ?? null,
    draftVersion: from === null ? site.draftVersion : null,
    contentHash: '0'.repeat(63) + String(number % 10),
    pageCount: pages.length,
    publishedBy: { kind: 'member', userId, name: 'You (mock)' },
    approvalId: null,
    publishedAt: now(),
    live: true,
  };
  for (const other of state.versions) if (other.siteId === site.id) other.live = false;
  state.versions.push(version);
  site.published = {
    versionId: version.id,
    number,
    publishedAt: version.publishedAt,
    draftChanged: false,
  };
  site.publishing = { state: 'idle', approvalId: null, failureReason: null };
  return { outcome: 'queued' as const, jobId: `site.publish.${version.id}`, selfApproved: true };
}

function confirmOrRefuse(
  role: string,
  summary: ReturnType<typeof goLiveSummary>,
  input: { confirm?: true | undefined; summaryVersion?: string | undefined },
): void {
  if (role !== 'owner' && role !== 'admin') {
    throw new MockApiError(
      503,
      'SERVICE_UNAVAILABLE',
      'The sample data has no Approvals inbox for websites yet.',
    );
  }
  if (input.confirm !== true || input.summaryVersion !== summary.version) {
    throw new MockApiError(409, 'CONFLICT', 'Check the summary, then confirm it.', {
      reason: 'confirmation_required',
      summary,
    });
  }
}

// ---- Domains (day 26) ---------------------------------------------------------------------------

const modeLabelOf = (mode: DomainMode) =>
  DOMAIN_MODE_OPTIONS.find((option) => option.value === mode)?.label ?? mode;

/** A stand-in for our host of a rewrite-rule domain (the real one is a hash of the domain). */
const rewriteHostOf = (domain: string) =>
  `fwd--${Array.from(domain)
    .reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)
    .toString(16)
    .padStart(16, '0')
    .slice(-16)}.${PLATFORM_DOMAIN}`;

function recordsFor(domain: string, mode: DomainMode, ok: boolean): DnsRecord[] {
  if (mode === 'folder_rewrite') return [];
  const status = ok ? 'ok' : 'missing';
  const labels = domain.split('.');
  const apex = labels.length === 2;
  const records: DnsRecord[] = apex
    ? [{ type: 'A', name: '@', value: '76.76.21.21', status }]
    : [
        {
          type: 'CNAME',
          name: labels.slice(0, -2).join('.'),
          value: 'cname.vercel-dns.com.',
          status,
        },
      ];
  if (apex && mode === 'full_site') {
    records.push({ type: 'CNAME', name: 'www', value: 'cname.vercel-dns.com.', status });
  }
  return records;
}

/** The view of a domain, its derived fields made again from its state. */
function domainView(domain: MockDomain): SiteDomain {
  const { checks: _c, ...view } = domain;
  return siteDomainSchema.parse({
    ...view,
    modeLabel: modeLabelOf(view.mode),
    dnsRecords: recordsFor(view.domain, view.mode, view.verification === 'verified'),
    rewriteRules:
      view.mode === 'folder_rewrite' ? domainRewriteRules(rewriteHostOf(view.domain)) : [],
    notReadyReason: domainNotReadyReason(view),
  });
}

function domainOf(state: State, siteId: string, domainId: string): MockDomain {
  const domain = state.domains.find((d) => d.id === domainId && d.siteId === siteId);
  if (domain === undefined) throw notFound();
  return domain;
}

/** Sample data: an own server that is not a public address. */
const isPrivateOrigin = (host: string) =>
  /^(?:10|127|192\.168)\./.test(host) || /(?:^|\.)(?:internal|intranet|corp)(?:\.|$)/.test(host);

function originNotPublic(): MockApiError {
  return new MockApiError(
    400,
    'VALIDATION_ERROR',
    'The address of your own server must be a public address on the internet, not a private or internal one.',
    {
      reason: 'origin_not_public',
      issues: [
        {
          path: ['originHost'],
          code: 'origin_not_public',
          message: 'Use a public address, such as origin.abc.com.',
        },
      ],
    },
  );
}

type SiteParams = { businessId: string; siteId: string };
type DomainParams = SiteParams & { domainId: string };
type PageParams = SiteParams & { pageId: string };
type SectionParams = PageParams & { sectionId: string };

export const websiteHandlers = [
  // ---- Sites -----------------------------------------------------------------------------------
  http.get<{ businessId: string }>(`${BUSINESS}/sites`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      return ok(siteListSchema, {
        data: state.sites.map((s) => withCounts(state, s)),
        nextCursor: null,
      });
    }),
  ),

  http.post<{ businessId: string }>(`${BUSINESS}/sites`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, state } = open(request, params.businessId, 'drafts.write');
      const input = parseInput(createSiteRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        if (state.sites.length >= SITE_LIMITS.sitesPerBusiness) {
          throw conflict(
            'site_limit_reached',
            `A business can have ${String(SITE_LIMITS.sitesPerBusiness)} sites.`,
          );
        }
        const slug =
          input.slug ??
          `${input.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 30)}-${uuidv7().slice(-4)}`.replace(/^-/, 'site-');
        const at = now();
        const site: Site = {
          id: uuidv7(),
          name: input.name,
          kind: input.kind,
          slug,
          freeAddress: `https://${slug}.${PLATFORM_DOMAIN}`,
          theme: { primaryColor: '#0f6cbd', accentColor: '#c4314b', font: 'inter', logo: null },
          tracking: { metaPixelId: null, ga4Id: null },
          whatsapp: { number: null, message: 'Hi! I found you on your website.' },
          draftVersion: 1,
          published: null,
          publishing: { state: 'idle', approvalId: null, failureReason: null },
          pageCount: 1,
          createdAt: at,
          updatedAt: at,
        };
        state.sites.push(site);
        state.pages.push(newPage(site.id, 'Home', '/', 'page', 0));
        return ok(siteSchema, withCounts(state, site), 201);
      });
    }),
  ),

  http.get<SiteParams>(SITE, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      return ok(siteSchema, withCounts(state, siteOf(state, params.siteId)));
    }),
  ),

  http.patch<SiteParams>(SITE, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const input = parseInput(updateSiteRequestSchema, await readBody(request));
      bump(site, input.draftVersion);
      const { draftVersion: _sent, ...changes } = input;
      Object.assign(site, changes);
      if (input.slug !== undefined) site.freeAddress = `https://${input.slug}.${PLATFORM_DOMAIN}`;
      return ok(siteSchema, withCounts(state, site));
    }),
  ),

  // ---- Pages and the menu ----------------------------------------------------------------------
  http.get<SiteParams>(`${SITE}/pages`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      const site = siteOf(state, params.siteId);
      return ok(sitePageListSchema, {
        data: sitePages(state, site.id).map(summaryOf),
        nextCursor: null,
        siteDraftVersion: site.draftVersion,
      });
    }),
  ),

  http.post<SiteParams>(`${SITE}/pages`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const input = parseInput(createPageRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        if (state.pages.filter((p) => p.siteId === site.id).length >= SITE_LIMITS.pagesPerSite) {
          throw conflict(
            'page_limit_reached',
            `A site can have ${String(SITE_LIMITS.pagesPerSite)} pages.`,
          );
        }
        checkPath(state, site.id, input.path, input.kind);
        bump(site, input.draftVersion);
        const inMenu = input.inMenu ?? input.kind === 'page';
        const page = newPage(
          site.id,
          input.title,
          input.path,
          input.kind,
          inMenu ? nextMenuOrder(state, site.id) : null,
        );
        state.pages.push(page);
        return ok(pageSchema, fullPage(site, page), 201);
      });
    }),
  ),

  http.put<SiteParams>(`${SITE}/navigation`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const input = parseInput(updateNavigationRequestSchema, await readBody(request));
      for (const id of input.pageIds) pageOf(state, site.id, id);
      bump(site, input.draftVersion);
      for (const page of state.pages.filter((p) => p.siteId === site.id)) {
        const at = input.pageIds.indexOf(page.id);
        page.menuOrder = at === -1 ? null : at;
      }
      return ok(sitePageListSchema, {
        data: sitePages(state, site.id).map(summaryOf),
        nextCursor: null,
        siteDraftVersion: site.draftVersion,
      });
    }),
  ),

  http.get<PageParams>(PAGE, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      const site = siteOf(state, params.siteId);
      return ok(pageSchema, fullPage(site, pageOf(state, site.id, params.pageId)));
    }),
  ),

  http.patch<PageParams>(PAGE, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const page = pageOf(state, site.id, params.pageId);
      const input = parseInput(updatePageRequestSchema, await readBody(request));
      if (input.path !== undefined && input.path !== page.path) {
        if (page.path === '/') throw conflict('path_taken', 'The home page stays at /.');
        checkPath(state, site.id, input.path, page.kind, page.id);
      }
      bump(site, input.draftVersion);
      const { draftVersion: _sent, ...changes } = input;
      Object.assign(page, changes, { updatedAt: now() });
      return ok(pageSchema, fullPage(site, page));
    }),
  ),

  http.post<PageParams>(`${PAGE}/duplicate`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const from = pageOf(state, site.id, params.pageId);
      const input = parseInput(duplicatePageRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        checkPath(state, site.id, input.path, from.kind);
        bump(site, input.draftVersion);
        const page: StoredPage = {
          ...structuredClone(from),
          id: uuidv7(),
          title: input.title,
          path: input.path,
          menuOrder: null,
          updatedAt: now(),
          sections: from.sections.map((s) => ({ ...structuredClone(s), id: uuidv7() })),
        };
        state.pages.push(page);
        return ok(pageSchema, fullPage(site, page), 201);
      });
    }),
  ),

  http.delete<PageParams>(PAGE, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const page = pageOf(state, site.id, params.pageId);
      const { draftVersion } = parseInput(draftVersionQuerySchema, queryOf(request));
      if (page.path === '/') throw conflict('path_taken', 'The home page cannot be deleted.');
      bump(site, draftVersion);
      state.pages = state.pages.filter((p) => p.id !== page.id);
      return noContent();
    }),
  ),

  // ---- Sections --------------------------------------------------------------------------------
  http.post<PageParams>(`${PAGE}/sections`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const page = pageOf(state, site.id, params.pageId);
      const input = parseInput(addSectionRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        if (page.sections.length >= SITE_LIMITS.sectionsPerPage) {
          throw conflict(
            'section_limit_reached',
            `A page can have ${String(SITE_LIMITS.sectionsPerPage)} sections.`,
          );
        }
        let content = input.content;
        if (input.templateId !== undefined) {
          const template = [...STARTERS, ...state.templates].find((t) => t.id === input.templateId);
          if (template === undefined) throw notFound();
          content = structuredClone(template.content);
        }
        if (content === undefined) throw notFound();
        bump(site, input.draftVersion);
        const section: Section = { id: uuidv7(), hidden: false, content };
        page.sections.splice(input.position ?? page.sections.length, 0, section);
        page.updatedAt = now();
        return ok(pageSchema, fullPage(site, page), 201);
      });
    }),
  ),

  http.put<PageParams>(`${PAGE}/sections/order`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const page = pageOf(state, site.id, params.pageId);
      const input = parseInput(reorderSectionsRequestSchema, await readBody(request));
      const known = new Set(page.sections.map((s) => s.id));
      if (input.sectionIds.length !== known.size || input.sectionIds.some((id) => !known.has(id))) {
        throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
          issues: [
            { path: 'sectionIds', code: 'custom', message: 'List every section of the page once.' },
          ],
        });
      }
      bump(site, input.draftVersion);
      page.sections = input.sectionIds.map(
        (id) => page.sections.find((s) => s.id === id) as Section,
      );
      page.updatedAt = now();
      return ok(pageSchema, fullPage(site, page));
    }),
  ),

  http.patch<SectionParams>(`${PAGE}/sections/:sectionId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const page = pageOf(state, site.id, params.pageId);
      const section = page.sections.find((s) => s.id === params.sectionId);
      if (section === undefined) throw notFound();
      const input = parseInput(updateSectionRequestSchema, await readBody(request));
      if (input.content !== undefined && input.content.type !== section.content.type) {
        throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
          issues: [{ path: 'content.type', code: 'custom', message: 'A section keeps its type.' }],
        });
      }
      bump(site, input.draftVersion);
      if (input.content !== undefined) section.content = input.content;
      if (input.hidden !== undefined) section.hidden = input.hidden;
      page.updatedAt = now();
      return ok(pageSchema, fullPage(site, page));
    }),
  ),

  http.post<SectionParams>(`${PAGE}/sections/:sectionId/duplicate`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const page = pageOf(state, site.id, params.pageId);
      const at = page.sections.findIndex((s) => s.id === params.sectionId);
      const from = page.sections[at];
      if (from === undefined) throw notFound();
      const input = parseInput(duplicateSectionRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        if (page.sections.length >= SITE_LIMITS.sectionsPerPage) {
          throw conflict(
            'section_limit_reached',
            `A page can have ${String(SITE_LIMITS.sectionsPerPage)} sections.`,
          );
        }
        bump(site, input.draftVersion);
        page.sections.splice(at + 1, 0, { ...structuredClone(from), id: uuidv7() });
        page.updatedAt = now();
        return ok(pageSchema, fullPage(site, page), 201);
      });
    }),
  ),

  http.delete<SectionParams>(`${PAGE}/sections/:sectionId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const page = pageOf(state, site.id, params.pageId);
      if (!page.sections.some((s) => s.id === params.sectionId)) throw notFound();
      const { draftVersion } = parseInput(draftVersionQuerySchema, queryOf(request));
      bump(site, draftVersion);
      page.sections = page.sections.filter((s) => s.id !== params.sectionId);
      page.updatedAt = now();
      return ok(pageSchema, fullPage(site, page));
    }),
  ),

  // ---- AI generation and Write with AI (day 24) ------------------------------------------------
  http.post<SiteParams>(`${SITE}/generate`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const input = parseInput(generateSiteRequestSchema, await readBody(request));
      if (site.draftVersion !== input.draftVersion) {
        throw new MockApiError(409, 'CONFLICT', 'Somebody else changed this site. Load it again.', {
          reason: 'draft_changed',
          draftVersion: site.draftVersion,
        });
      }
      const latest = state.generations.findLast((g) => g.siteId === site.id);
      if (latest !== undefined && settleGeneration(state, latest).state !== 'done') {
        if (latest.state !== 'failed') {
          throw conflict(
            'generation_running',
            'AI is already writing this website. Wait for it to finish.',
          );
        }
      }
      const filled = new Set(
        state.pages.filter((p) => p.siteId === site.id && p.sections.length > 0).map((p) => p.path),
      );
      const pages = planGeneratedPages([]).filter(
        (p) => input.replaceExisting || !filled.has(p.path),
      ).length;
      if (pages === 0) {
        throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
          issues: [
            {
              path: 'replaceExisting',
              code: 'nothing_to_generate',
              message:
                'Every page already has sections. Choose to replace them to write them again.',
            },
          ],
        });
      }
      const { estimate } = estimateFor(
        getMockAi(db),
        business,
        auth.userId,
        'content.website',
        pages,
      );
      if (estimate.requiresConfirmation && input.confirmed !== true) {
        throw new MockApiError(
          428,
          'AI_CONFIRM_REQUIRED',
          'This AI task uses a large share of credits. Confirm to continue.',
          {
            reason: 'confirm_required',
            estimate,
          },
        );
      }
      return idempotent(request, auth, db, () => {
        const generation: MockGeneration = {
          id: uuidv7(),
          siteId: site.id,
          replaceExisting: input.replaceExisting,
          applied: false,
          state: 'queued',
          pagesPlanned: pages,
          pagesWritten: 0,
          sectionsLeftEmpty: 0,
          failureReason: null,
          creditsUsed: 0,
          startedAt: now(),
          finishedAt: null,
        };
        state.generations.push(generation);
        return ok(siteGenerationSchema, settleGeneration(state, generation), 202);
      });
    }),
  ),

  http.get<SiteParams>(`${SITE}/generation`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      const site = siteOf(state, params.siteId);
      const latest = state.generations.findLast((g) => g.siteId === site.id);
      if (latest === undefined) throw notFound();
      return ok(siteGenerationSchema, settleGeneration(state, latest));
    }),
  ),

  http.post<SectionParams>(`${PAGE}/sections/:sectionId/write-with-ai`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const page = pageOf(state, site.id, params.pageId);
      const section = page.sections.find((s) => s.id === params.sectionId);
      if (section === undefined) throw notFound();
      const input = parseInput(writeSectionWithAiRequestSchema, await readBody(request));
      if (site.draftVersion !== input.draftVersion) {
        throw new MockApiError(409, 'CONFLICT', 'Somebody else changed this site. Load it again.', {
          reason: 'draft_changed',
          draftVersion: site.draftVersion,
        });
      }
      const type = section.content.type;
      if (!isAiWritableSection(type)) {
        throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
          issues: [
            {
              path: 'sectionId',
              code: 'section_not_ai_writable',
              message:
                'AI does not write customer quotes, prices, pictures or maps. Change this section yourself.',
            },
          ],
        });
      }
      const words = toAiSectionText(section.content);
      const content = fromAiSection(
        type,
        {
          ...words,
          heading: `${words.heading ?? 'Rewritten'} (${input.instruction})`.slice(0, 120),
        },
        section.content,
      );
      if (content === null)
        throw conflict('ai_no_proposal', 'AI could not rewrite this section. Try other words.');
      return ok(writeSectionWithAiResponseSchema, { content, creditsUsed: 10 });
    }),
  ),

  // ---- Publish, versions and rollback (day 24) --------------------------------------------------
  http.post<SiteParams>(`${SITE}/publish`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { auth, role, state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const input = parseInput(publishSiteRequestSchema, await readBody(request));
      if (site.draftVersion !== input.draftVersion) {
        throw new MockApiError(
          409,
          'CONFLICT',
          'This website changed since you opened it. Look at it again, then publish it.',
          {
            reason: 'draft_changed',
            draftVersion: site.draftVersion,
          },
        );
      }
      const pages = sitePages(state, site.id)
        .filter((p) => !p.hidden)
        .map((p) => ({ path: p.path, title: p.title }));
      confirmOrRefuse(
        role,
        goLiveSummary(site, pages, { kind: 'draft', version: site.draftVersion }),
        input,
      );
      return ok(actionResultSchema, goLive(state, site, pages, null, auth.userId), 202);
    }),
  ),

  http.get<SiteParams>(`${SITE}/versions`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      const site = siteOf(state, params.siteId);
      const data = state.versions
        .filter((v) => v.siteId === site.id)
        .sort((a, b) => b.number - a.number)
        .map(({ siteId: _s, pages: _p, ...version }) => version);
      return ok(siteVersionListSchema, { data, nextCursor: null });
    }),
  ),

  http.post<SiteParams & { versionId: string }>(
    `${SITE}/versions/:versionId/rollback`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const { auth, role, state } = open(request, params.businessId, 'drafts.write');
        const site = siteOf(state, params.siteId);
        const from = state.versions.find((v) => v.id === params.versionId && v.siteId === site.id);
        if (from === undefined) throw notFound();
        const input = parseInput(rollbackSiteRequestSchema, (await readBody(request)) ?? {});
        confirmOrRefuse(
          role,
          goLiveSummary(site, from.pages, { kind: 'published_version', version: from.number }),
          input,
        );
        return ok(actionResultSchema, goLive(state, site, from.pages, from, auth.userId), 202);
      }),
  ),

  // ---- Domains (day 26) ------------------------------------------------------------------------
  http.get<SiteParams>(`${SITE}/domains`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      const site = siteOf(state, params.siteId);
      return ok(siteDomainListSchema, {
        data: state.domains.filter((d) => d.siteId === site.id).map(domainView),
        nextCursor: null,
        recommendedModes: [...RECOMMENDED_DOMAIN_MODES.none],
      });
    }),
  ),

  http.post<SiteParams>(`${SITE}/domains`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { auth, db, state } = open(request, params.businessId, 'business.settings');
      const site = siteOf(state, params.siteId);
      const input = parseInput(addDomainRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        if (state.domains.some((d) => d.domain === input.domain)) {
          throw conflict(
            'domain_exists',
            'This domain is already connected to one of your websites.',
          );
        }
        if (input.originHost !== null && isPrivateOrigin(input.originHost)) throw originNotPublic();
        const domain: MockDomain = {
          checks: 0,
          id: uuidv7(),
          siteId: site.id,
          domain: input.domain,
          mode: input.mode,
          modeLabel: modeLabelOf(input.mode),
          originHost: input.originHost,
          verification: 'pending',
          ssl: 'pending',
          live: 'not_live',
          approvalId: null,
          dnsRecords: [],
          rewriteRules: [],
          notReadyReason: null,
          pendingChange: null,
          lastCheckedAt: now(),
          liveAt: null,
          createdAt: now(),
        };
        state.domains.push(domain);
        return ok(siteDomainSchema, domainView(domain), 201);
      });
    }),
  ),

  http.patch<DomainParams>(`${SITE}/domains/:domainId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'business.settings');
      siteOf(state, params.siteId);
      const domain = domainOf(state, params.siteId, params.domainId);
      const input = parseInput(updateDomainRequestSchema, await readBody(request));
      if (input.originHost !== null && isPrivateOrigin(input.originHost)) throw originNotPublic();
      if (domain.live !== 'not_live') {
        if ((domain.mode === 'folder_rewrite') !== (input.mode === 'folder_rewrite')) {
          throw new MockApiError(
            400,
            'VALIDATION_ERROR',
            'A live domain cannot move to or from a rewrite rule. Remove it, then add it again with the new set-up.',
          );
        }
        domain.pendingChange =
          domain.mode === input.mode && domain.originHost === input.originHost
            ? null
            : { mode: input.mode, originHost: input.originHost };
      } else {
        domain.mode = input.mode;
        domain.originHost = input.originHost;
        domain.verification = 'pending';
        domain.ssl = 'pending';
        domain.checks = 0;
      }
      return ok(siteDomainSchema, domainView(domain));
    }),
  ),

  http.post<DomainParams>(`${SITE}/domains/:domainId/check`, ({ request, params }) =>
    handle(async () => {
      await delay(600);
      const { state } = open(request, params.businessId, 'drafts.write');
      siteOf(state, params.siteId);
      const domain = domainOf(state, params.siteId, params.domainId);
      domain.checks += 1;
      if (domain.checks >= 1) domain.verification = 'verified';
      if (domain.checks >= 2) domain.ssl = 'issued';
      domain.lastCheckedAt = now();
      return ok(siteDomainSchema, domainView(domain));
    }),
  ),

  http.post<DomainParams>(`${SITE}/domains/:domainId/go-live`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { role, state } = open(request, params.businessId, 'drafts.write');
      const site = siteOf(state, params.siteId);
      const domain = domainOf(state, params.siteId, params.domainId);
      const input = parseInput(domainGoLiveRequestSchema, (await readBody(request)) ?? {});
      const live = state.versions.find((v) => v.siteId === site.id && v.live);
      if (live === undefined) {
        throw conflict(
          'site_not_published',
          'Publish the website first, then put its domain live.',
        );
      }
      const reason = domainNotReadyReason(domain);
      if (reason !== null) throw conflict('domain_not_ready', reason);
      confirmOrRefuse(
        role,
        goLiveSummary(
          site,
          live.pages,
          { kind: 'published_version', version: live.number },
          domain,
        ),
        input,
      );
      if (domain.pendingChange !== null) {
        domain.mode = domain.pendingChange.mode;
        domain.originHost = domain.pendingChange.originHost;
        domain.pendingChange = null;
      }
      domain.live = 'live';
      domain.liveAt ??= now();
      return ok(
        actionResultSchema,
        { outcome: 'queued', jobId: `domain.go_live.${domain.id}`, selfApproved: true },
        202,
      );
    }),
  ),

  http.delete<DomainParams>(`${SITE}/domains/:domainId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId, 'business.settings');
      siteOf(state, params.siteId);
      const domain = domainOf(state, params.siteId, params.domainId);
      state.domains = state.domains.filter((d) => d.id !== domain.id);
      return noContent();
    }),
  ),

  // ---- Templates -------------------------------------------------------------------------------
  http.get<{ businessId: string }>(`${BUSINESS}/section-templates`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      const query = parseInput(sectionTemplateListQuerySchema, queryOf(request));
      const all = [...STARTERS, ...state.templates].filter(
        (t) => query.type === undefined || t.type === query.type,
      );
      return ok(sectionTemplateListSchema, { data: all.slice(0, query.limit), nextCursor: null });
    }),
  ),

  http.post<{ businessId: string }>(`${BUSINESS}/section-templates`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, state } = open(request, params.businessId, 'drafts.write');
      const input = parseInput(createSectionTemplateRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        let content = input.content;
        if (input.fromSection !== undefined) {
          const { siteId, pageId, sectionId } = input.fromSection;
          const section = pageOf(state, siteOf(state, siteId).id, pageId).sections.find(
            (s) => s.id === sectionId,
          );
          if (section === undefined) throw notFound();
          content = structuredClone(section.content);
        }
        if (content === undefined) throw notFound();
        const template: SectionTemplate = {
          id: uuidv7(),
          name: input.name,
          source: 'business',
          type: content.type,
          content,
          createdAt: now(),
        };
        state.templates.unshift(template);
        return ok(sectionTemplateSchema, template, 201);
      });
    }),
  ),
  // ---- Published pages (day 27): the draft's offers pages of sites that are live -----------------
  http.get<{ businessId: string }>(`${BUSINESS}/published-pages`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { state } = open(request, params.businessId);
      const all = queryOf(request).kind === 'all';
      const data = state.sites
        .filter((site) => site.published !== null)
        .flatMap((site) =>
          state.pages
            .filter((p) => p.siteId === site.id && !p.hidden && (all || p.kind !== 'page'))
            .map((p) => ({
              siteId: site.id,
              siteName: site.name,
              path: p.path,
              title: p.title,
              kind: p.kind,
              url: `${site.freeAddress}${p.path}`,
            })),
        );
      return ok(publishedPageLinkListSchema, { data, nextCursor: null });
    }),
  ),

  // ---- Forms (day 27) --------------------------------------------------------------------------
  http.get<{ businessId: string }>(`${BUSINESS}/forms`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { business, state } = open(request, params.businessId);
      return ok(formListSchema, {
        data: state.forms.filter((f) => !f.deleted).map((f) => formView(state, business.name, f)),
        nextCursor: null,
      });
    }),
  ),

  http.post<{ businessId: string }>(`${BUSINESS}/forms`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { auth, db, business, state } = open(request, params.businessId, 'drafts.write');
      const input = parseInput(createFormRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        if (state.forms.filter((f) => !f.deleted).length >= FORM_LIMITS.formsPerBusiness) {
          throw conflict('form_limit_reached', 'A business can have at most 50 forms.');
        }
        const form: StoredForm = {
          id: uuidv7(),
          name: input.name,
          fields: input.fields,
          consentChannels: input.consentChannels,
          submitLabel: input.submitLabel,
          successMessage: input.successMessage,
          continueOnWhatsapp: input.continueOnWhatsapp,
          version: 1,
          deleted: false,
          createdAt: now(),
          updatedAt: now(),
        };
        state.forms.push(form);
        return ok(formSchema, formView(state, business.name, form), 201);
      });
    }),
  ),

  http.get<{ businessId: string; formId: string }>(`${BUSINESS}/forms/:formId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { business, state } = open(request, params.businessId);
      return ok(formSchema, formView(state, business.name, formOf(state, params.formId)));
    }),
  ),

  http.patch<{ businessId: string; formId: string }>(
    `${BUSINESS}/forms/:formId`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const { business, state } = open(request, params.businessId, 'drafts.write');
        const form = formOf(state, params.formId);
        const input = parseInput(updateFormRequestSchema, await readBody(request));
        if (input.version !== form.version) {
          throw conflict('draft_changed', 'Someone else changed this form. Reload it, then try again.');
        }
        if (input.name !== undefined) form.name = input.name;
        if (input.fields !== undefined) form.fields = input.fields;
        if (input.consentChannels !== undefined) form.consentChannels = input.consentChannels;
        if (input.submitLabel !== undefined) form.submitLabel = input.submitLabel;
        if (input.successMessage !== undefined) form.successMessage = input.successMessage;
        if (input.continueOnWhatsapp !== undefined) form.continueOnWhatsapp = input.continueOnWhatsapp;
        form.version += 1;
        form.updatedAt = now();
        return ok(formSchema, formView(state, business.name, form));
      }),
  ),

  http.delete<{ businessId: string; formId: string }>(
    `${BUSINESS}/forms/:formId`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const { business, state } = open(request, params.businessId, 'drafts.write');
        const form = formOf(state, params.formId);
        if (formView(state, business.name, form).usedOn.length > 0) {
          throw conflict(
            'form_in_use',
            'This form is on a page or a live site. Remove it from those pages and publish, then delete it.',
          );
        }
        if (queryOf(request).version !== String(form.version)) {
          throw conflict('draft_changed', 'Someone else changed this form. Reload it, then try again.');
        }
        form.deleted = true;
        return noContent();
      }),
  ),

  http.get<{ businessId: string; formId: string }>(
    `${BUSINESS}/forms/:formId/submissions`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const { state } = open(request, params.businessId);
        if (!state.forms.some((f) => f.id === params.formId)) throw notFound();
        return ok(formSubmissionListSchema, {
          data: state.submissions.filter((s) => s.formId === params.formId),
          nextCursor: null,
        });
      }),
  ),
];
