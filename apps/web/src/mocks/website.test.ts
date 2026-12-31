import { setupServer } from 'msw/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { resetMockDb, type MockDb } from './db';
import { MOCK_GENERATION_TIMING, resetMockWebsite, websiteHandlers } from './website';

const server = setupServer(...websiteHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

let db: MockDb;
let dental: string;
let fitness: string;
let yoga: string;
const idOf = (name: string) => db.businesses.find((b) => b.name === name)?.id ?? '';
beforeEach(() => {
  db = resetMockDb();
  resetMockWebsite();
  dental = idOf('Sunrise Dental');
  fitness = idOf('Metro Fitness');
  yoga = idOf('Lotus Yoga Studio');
});

const api = createWebsiteEndpoints(() => Promise.resolve('mock-token'));
const HERO = { type: 'hero', version: 1, heading: 'Smiles for everyone' } as const;

describe('mock website API', () => {
  it('makes a site with a home page in the menu, once for a repeated Idempotency-Key', async () => {
    const site = await api.createSite(dental, { name: 'Sunrise Dental' }, 'key-site-1');
    const again = await api.createSite(dental, { name: 'Sunrise Dental' }, 'key-site-1');
    expect(again.id).toBe(site.id);
    const pages = await api.listPages(dental, site.id);
    expect(pages.data.map((p) => [p.path, p.menuOrder])).toEqual([['/', 0]]);
  });

  it('adds, moves, hides and deletes sections, each change moving the draft version on', async () => {
    const site = await api.createSite(dental, { name: 'Site' }, 'key-site-2');
    const home = (await api.listPages(dental, site.id)).data[0];
    if (home === undefined) throw new Error('no home page');
    let page = await api.addSection(
      dental,
      site.id,
      home.id,
      { draftVersion: 1, content: HERO },
      'key-s-1',
    );
    page = await api.addSection(
      dental,
      site.id,
      home.id,
      {
        draftVersion: page.siteDraftVersion,
        position: 0,
        templateId: '019b7400-0000-7000-8000-000000000002',
      },
      'key-s-2',
    );
    expect(page.sections.map((s) => s.content.type)).toEqual(['faq', 'hero']);
    const ids = page.sections.map((s) => s.id).reverse();
    page = await api.reorderSections(dental, site.id, home.id, {
      draftVersion: page.siteDraftVersion,
      sectionIds: ids,
    });
    expect(page.sections.map((s) => s.content.type)).toEqual(['hero', 'faq']);
    const [hero] = page.sections;
    if (hero === undefined) throw new Error('no section');
    page = await api.updateSection(dental, site.id, home.id, hero.id, {
      draftVersion: page.siteDraftVersion,
      hidden: true,
    });
    expect(page.sections[0]?.hidden).toBe(true);
    page = await api.deleteSection(dental, site.id, home.id, hero.id, page.siteDraftVersion);
    expect(page.sections).toHaveLength(1);
    expect(page.siteDraftVersion).toBe(6);
  });

  it('answers 409 draft_changed to a change made on an old version', async () => {
    const site = await api.createSite(dental, { name: 'Site' }, 'key-site-3');
    await api.createPage(
      dental,
      site.id,
      { draftVersion: 1, title: 'About', path: '/about' },
      'key-p-1',
    );
    await expect(
      api.createPage(dental, site.id, { draftVersion: 1, title: 'Team', path: '/team' }, 'key-p-2'),
    ).rejects.toMatchObject({ status: 409, details: { reason: 'draft_changed', draftVersion: 2 } });
  });

  it('refuses a taken path, a Viewer and another business', async () => {
    const site = await api.createSite(dental, { name: 'Site' }, 'key-site-4');
    await expect(
      api.createPage(
        dental,
        site.id,
        { draftVersion: 1, title: 'Home again', path: '/' },
        'key-p-3',
      ),
    ).rejects.toMatchObject({ status: 409, details: { reason: 'path_taken' } });
    await expect(api.getSite(yoga, site.id)).rejects.toMatchObject({ status: 404 });
    await expect(api.createSite(fitness, { name: 'Gym' }, 'key-site-5')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('keeps the menu in the order sent and leaves other pages out', async () => {
    const site = await api.createSite(dental, { name: 'Site' }, 'key-site-6');
    const about = await api.createPage(
      dental,
      site.id,
      { draftVersion: 1, title: 'About', path: '/about' },
      'key-p-4',
    );
    const home = (await api.listPages(dental, site.id)).data.find((p) => p.path === '/');
    const list = await api.updateNavigation(dental, site.id, {
      draftVersion: about.siteDraftVersion,
      pageIds: [about.id],
    });
    expect(list.data.map((p) => [p.path, p.menuOrder])).toEqual([
      ['/about', 0],
      ['/', null],
    ]);
    expect(home?.menuOrder).toBe(0);
  });

  it('asks to confirm AI generation, then writes the pages', async () => {
    MOCK_GENERATION_TIMING.perPageMs = 0;
    const site = await api.createSite(dental, { name: 'Site' }, 'key-site-7');
    await expect(
      api.generateSite(dental, site.id, { draftVersion: 1 }, 'key-g-1'),
    ).rejects.toMatchObject({
      status: 428,
      code: 'AI_CONFIRM_REQUIRED',
    });
    const generation = await api.generateSite(
      dental,
      site.id,
      { draftVersion: 1, confirmed: true },
      'key-g-2',
    );
    expect(generation).toMatchObject({ state: 'done', pagesPlanned: 4, pagesWritten: 4 });
    const pages = await api.listPages(dental, site.id);
    expect(pages.data.map((p) => p.path)).toEqual(['/', '/about', '/services', '/contact']);
    expect(pages.siteDraftVersion).toBe(2);
    MOCK_GENERATION_TIMING.perPageMs = 800;
  });

  it('proposes new words for a section and saves nothing', async () => {
    const site = await api.createSite(dental, { name: 'Site' }, 'key-site-8');
    const home = (await api.listPages(dental, site.id)).data[0];
    if (home === undefined) throw new Error('no home page');
    const page = await api.addSection(
      dental,
      site.id,
      home.id,
      { draftVersion: 1, content: HERO },
      'key-s-3',
    );
    const section = page.sections[0];
    if (section === undefined) throw new Error('no section');
    const proposal = await api.writeSectionWithAi(dental, site.id, home.id, section.id, {
      draftVersion: page.siteDraftVersion,
      instruction: 'shorter',
    });
    expect(proposal.content).toMatchObject({
      type: 'hero',
      heading: 'Smiles for everyone (shorter)',
    });
    expect((await api.getPage(dental, site.id, home.id)).sections[0]?.content).toMatchObject(HERO);
  });

  it('publishes after the Owner confirms the summary, and rolls back as a new version', async () => {
    const site = await api.createSite(dental, { name: 'Site' }, 'key-site-9');
    const refused = await api
      .publishSite(dental, site.id, { draftVersion: 1 }, 'key-pub-1')
      .catch((e: unknown) => e);
    const summary = (refused as { details: { summary: { version: string; pageCount: number } } })
      .details.summary;
    expect(summary.pageCount).toBe(1);
    const first = await api.publishSite(
      dental,
      site.id,
      { draftVersion: 1, confirm: true, summaryVersion: summary.version },
      'key-pub-2',
    );
    expect(first).toMatchObject({ outcome: 'queued', selfApproved: true });
    const [v1] = (await api.listVersions(dental, site.id)).data;
    if (v1 === undefined) throw new Error('no version');
    const again = await api
      .rollbackSite(dental, site.id, v1.id, {}, 'key-rb-1')
      .catch((e: unknown) => e);
    const rollback = (again as { details: { summary: { version: string } } }).details.summary;
    await api.rollbackSite(
      dental,
      site.id,
      v1.id,
      { confirm: true, summaryVersion: rollback.version },
      'key-rb-2',
    );
    const versions = (await api.listVersions(dental, site.id)).data;
    expect(versions.map((v) => [v.number, v.kind, v.live])).toEqual([
      [2, 'rollback', true],
      [1, 'publish', false],
    ]);
  });
});
