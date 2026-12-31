/**
 * Website module, day 23 (Week 4 plan; contracts modules/website/): sites, pages, the menu, the section editor and
 * section templates. Success, invalid input, wrong role and another business (404) for each route; the draft version
 * (409 `draft_changed`); unsafe content and another business's pictures are refused. Real PostgreSQL.
 */
import type { Page, SectionTemplate, Site, SitePageList } from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const editor = h.user('editor');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;
let otherMediaId: string;
let ownMediaId: string;

/** A business of its own for each group of tests: a business has at most 5 sites. */
async function freshBusiness(name: string): Promise<void> {
  businessId = (await h.createBusiness(owner, name)).id;
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  ownMediaId = (
    await h.database.forBusiness(businessId).mediaAsset.create({ data: image(businessId) })
  ).id;
}

const image = (business: string) => ({
  businessId: business,
  kind: 'image' as const,
  status: 'ready' as const,
  fileName: 'hero.png',
  contentType: 'image/png',
  sizeBytes: 1024,
  width: 1200,
  height: 800,
  storageKey: `businesses/${business}/media/01950000-0000-7000-8000-000000000001/original.png`,
});

beforeAll(async () => {
  otherBusinessId = (await h.createBusiness(stranger, 'Other website')).id;
  otherMediaId = (
    await h.database
      .forBusiness(otherBusinessId)
      .mediaAsset.create({ data: image(otherBusinessId) })
  ).id;
});

afterAll(() => h.close());

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
function call(method: Method, user: TestUser, rest: string, body?: object, business = businessId) {
  const req = request(h.app)
    [method](`/api/v1/businesses/${business}${rest}`)
    .set('Authorization', `Bearer ${user.token}`);
  return body === undefined ? req : req.send(body);
}

async function newSite(name = 'Sunrise Dental'): Promise<Site> {
  const res = await call('post', owner, '/sites', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Site;
}

async function homeOf(site: Site): Promise<Page> {
  const list = (await call('get', owner, `/sites/${site.id}/pages`)).body as SitePageList;
  const home = list.data.find((p) => p.path === '/');
  if (home === undefined) throw new Error('no home page');
  return (await call('get', owner, `/sites/${site.id}/pages/${home.id}`)).body as Page;
}

const hero = (heading = 'Gentle dental care') => ({ type: 'hero', version: 1, heading });

describe('sites', () => {
  beforeAll(() => freshBusiness('Website sites'));

  it('creates a site with a home page in the menu, from the Brain, at version 1', async () => {
    const site = await newSite();
    expect(site).toMatchObject({
      name: 'Sunrise Dental',
      kind: 'website',
      slug: 'sunrise-dental',
      draftVersion: 1,
      published: null,
      pageCount: 1,
      publishing: { state: 'idle', approvalId: null, failureReason: null },
    });
    expect(site.freeAddress).toMatch(/^https:\/\/sunrise-dental\./);
    const home = await homeOf(site);
    expect(home).toMatchObject({ path: '/', title: 'Home', menuOrder: 0, sections: [] });
  });

  it('changes settings with the draft version, and refuses a stale one', async () => {
    const site = await newSite('Settings');
    const res = await call('patch', owner, `/sites/${site.id}`, {
      draftVersion: site.draftVersion,
      tracking: { metaPixelId: '123456789012', ga4Id: 'G-AB12CD34EF' },
      whatsapp: { number: '+919840012345', message: 'Hi!' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ draftVersion: 2, tracking: { ga4Id: 'G-AB12CD34EF' } });
    const stale = await call('patch', owner, `/sites/${site.id}`, {
      draftVersion: 1,
      name: 'Late',
    });
    expectError(stale, 409, 'CONFLICT');
    expect(stale.body).toMatchObject({
      error: { details: { reason: 'draft_changed', draftVersion: 2 } },
    });
  });

  it('refuses a tracking ID that could carry code, and a logo of another business', async () => {
    const site = await newSite('Unsafe settings');
    expectError(
      await call('patch', owner, `/sites/${site.id}`, {
        draftVersion: 1,
        tracking: { metaPixelId: "1');alert(1)//", ga4Id: null },
      }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await call('patch', owner, `/sites/${site.id}`, {
        draftVersion: 1,
        theme: {
          primaryColor: '#000000',
          accentColor: '#ffffff',
          font: 'inter',
          logo: { mediaId: otherMediaId },
        },
      }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('lets a viewer read and refuses their changes; deleting needs Owner or Admin', async () => {
    const site = await newSite('Roles');
    expect((await call('get', viewer, `/sites/${site.id}`)).status).toBe(200);
    expectError(await call('post', viewer, '/sites', { name: 'Nope' }), 403, 'FORBIDDEN');
    expectError(await call('delete', editor, `/sites/${site.id}?draftVersion=1`), 403, 'FORBIDDEN');
    expect((await call('delete', owner, `/sites/${site.id}?draftVersion=1`)).status).toBe(204);
    expectError(await call('get', owner, `/sites/${site.id}`), 404, 'NOT_FOUND');
  });

  it("another business's site is 404", async () => {
    const site = await newSite('Mine');
    expectError(
      await call('get', stranger, `/sites/${site.id}`, undefined, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('pages and the menu', () => {
  beforeAll(() => freshBusiness('Website pages'));

  it('adds, renames, hides, duplicates and deletes pages; paths are unique and reserved paths refused', async () => {
    const site = await newSite('Pages');
    const created = await call('post', editor, `/sites/${site.id}/pages`, {
      draftVersion: 1,
      title: 'About us',
      path: '/about',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const about = created.body as Page;
    expect(about).toMatchObject({ menuOrder: 1, siteDraftVersion: 2 });

    const taken = await call('post', editor, `/sites/${site.id}/pages`, {
      draftVersion: 2,
      title: 'Again',
      path: '/about',
    });
    expectError(taken, 409, 'CONFLICT');
    expect(taken.body).toMatchObject({ error: { details: { reason: 'path_taken' } } });

    for (const path of ['/blog', '/offers/x', '/About', '/a/b/c/d']) {
      expectError(
        await call('post', editor, `/sites/${site.id}/pages`, {
          draftVersion: 2,
          title: 'x',
          path,
        }),
        400,
        'VALIDATION_ERROR',
      );
    }
    const landing = await call('post', editor, `/sites/${site.id}/pages`, {
      draftVersion: 2,
      title: 'Diwali offer',
      path: '/offers/diwali',
      kind: 'landing',
    });
    expect(landing.status).toBe(201);
    expect(landing.body).toMatchObject({ menuOrder: null });

    const hidden = await call('patch', editor, `/sites/${site.id}/pages/${about.id}`, {
      draftVersion: 3,
      hidden: true,
      title: 'About',
    });
    expect(hidden.body).toMatchObject({ hidden: true, title: 'About', siteDraftVersion: 4 });

    const copy = await call('post', editor, `/sites/${site.id}/pages/${about.id}/duplicate`, {
      draftVersion: 4,
      title: 'About 2',
      path: '/about-2',
    });
    expect(copy.status).toBe(201);
    const copied = copy.body as Page;

    expect(
      (await call('delete', editor, `/sites/${site.id}/pages/${copied.id}?draftVersion=5`)).status,
    ).toBe(204);
    const home = await homeOf(site);
    const homeDelete = await call(
      'delete',
      editor,
      `/sites/${site.id}/pages/${home.id}?draftVersion=6`,
    );
    expectError(homeDelete, 409, 'CONFLICT');
  });

  it('sets the menu order', async () => {
    const site = await newSite('Menu');
    const home = await homeOf(site);
    const about = (
      await call('post', owner, `/sites/${site.id}/pages`, {
        draftVersion: 1,
        title: 'About',
        path: '/about',
      })
    ).body as Page;
    const res = await call('put', owner, `/sites/${site.id}/navigation`, {
      draftVersion: 2,
      pageIds: [about.id, home.id],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = res.body as SitePageList;
    expect(list.data.map((p) => [p.path, p.menuOrder])).toEqual([
      ['/about', 0],
      ['/', 1],
    ]);
    expect(list.siteDraftVersion).toBe(3);
  });
});

describe('the section editor', () => {
  beforeAll(() => freshBusiness('Website sections'));

  it('adds, edits, hides, duplicates, reorders and deletes sections', async () => {
    const site = await newSite('Sections');
    const home = await homeOf(site);
    const base = `/sites/${site.id}/pages/${home.id}/sections`;

    const added = await call('post', editor, base, { draftVersion: 1, content: hero() });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    let page = added.body as Page;
    const first = page.sections[0];
    if (first === undefined) throw new Error('no section');
    expect(first.content).toMatchObject({ type: 'hero', layout: 'centered', image: null });

    page = (
      await call('post', editor, base, {
        draftVersion: 2,
        position: 0,
        content: {
          type: 'text',
          version: 1,
          body: [{ type: 'paragraph', children: [{ type: 'text', text: 'Hi' }] }],
        },
      })
    ).body as Page;
    expect(page.sections.map((s) => s.content.type)).toEqual(['text', 'hero']);

    const edited = await call('patch', editor, `${base}/${first.id}`, {
      draftVersion: 3,
      content: { ...hero('Brighter smiles'), image: { mediaId: ownMediaId } },
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);

    const hidden = await call('patch', editor, `${base}/${first.id}`, {
      draftVersion: 4,
      hidden: true,
    });
    expect((hidden.body as Page).sections.find((s) => s.id === first.id)?.hidden).toBe(true);

    const copy = await call('post', editor, `${base}/${first.id}/duplicate`, { draftVersion: 5 });
    page = copy.body as Page;
    expect(page.sections).toHaveLength(3);

    const ids = page.sections.map((s) => s.id).reverse();
    const reordered = await call('put', editor, `${base}/order`, {
      draftVersion: 6,
      sectionIds: ids,
    });
    expect((reordered.body as Page).sections.map((s) => s.id)).toEqual(ids);
    expectError(
      await call('put', editor, `${base}/order`, { draftVersion: 7, sectionIds: ids.slice(1) }),
      400,
      'VALIDATION_ERROR',
    );

    const deleted = await call('delete', editor, `${base}/${first.id}?draftVersion=7`);
    expect((deleted.body as Page).sections.map((s) => s.id)).not.toContain(first.id);
    expect((deleted.body as Page).siteDraftVersion).toBe(8);
  });

  it('refuses unsafe content, a changed type and another business’s picture', async () => {
    const site = await newSite('Unsafe sections');
    const home = await homeOf(site);
    const base = `/sites/${site.id}/pages/${home.id}/sections`;
    const bad = [
      { type: 'html', version: 1, html: '<script>alert(1)</script>' },
      { ...hero(), primaryButton: { label: 'Click', href: 'javascript:alert(1)' } },
      { ...hero(), customCss: 'body{display:none}' },
      { ...hero(), image: { url: 'https://evil.example/x.png' } },
      { ...hero(), image: { mediaId: otherMediaId } },
      { type: 'contact_form', version: 1, formId: '0193b8a0-0000-7000-8000-000000000001' },
    ];
    for (const content of bad) {
      expectError(
        await call('post', editor, base, { draftVersion: 1, content }),
        400,
        'VALIDATION_ERROR',
      );
    }
    const page = (await call('post', editor, base, { draftVersion: 1, content: hero() }))
      .body as Page;
    const id = page.sections[0]?.id ?? '';
    expectError(
      await call('patch', editor, `${base}/${id}`, {
        draftVersion: 2,
        content: { type: 'cta', version: 1, heading: 'x', button: { label: 'Go', href: '/' } },
      }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('refuses a viewer, and another business’s page is 404', async () => {
    const site = await newSite('Section roles');
    const home = await homeOf(site);
    const base = `/sites/${site.id}/pages/${home.id}/sections`;
    expectError(
      await call('post', viewer, base, { draftVersion: 1, content: hero() }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call('post', stranger, base, { draftVersion: 1, content: hero() }, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('section templates', () => {
  beforeAll(() => freshBusiness('Website templates'));

  it('lists our starters, saves a section as a template and inserts it', async () => {
    const site = await newSite('Templates');
    const home = await homeOf(site);
    const list = await call('get', viewer, '/section-templates');
    expect(list.status).toBe(200);
    const starters = (list.body as { data: SectionTemplate[] }).data.filter(
      (t) => t.source === 'starter',
    );
    expect(starters.length).toBeGreaterThan(0);

    const page = (
      await call('post', owner, `/sites/${site.id}/pages/${home.id}/sections`, {
        draftVersion: 1,
        content: hero('Saved'),
      })
    ).body as Page;
    const saved = await call('post', editor, '/section-templates', {
      name: 'Our banner',
      fromSection: { siteId: site.id, pageId: home.id, sectionId: page.sections[0]?.id },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const template = saved.body as SectionTemplate;
    expect(template).toMatchObject({ source: 'business', type: 'hero' });

    for (const templateId of [template.id, starters[0]?.id]) {
      const inserted = await call('post', editor, `/sites/${site.id}/pages/${home.id}/sections`, {
        draftVersion: ((await call('get', owner, `/sites/${site.id}`)).body as Site).draftVersion,
        templateId,
      });
      expect(inserted.status, JSON.stringify(inserted.body)).toBe(201);
    }

    expectError(
      await call('delete', viewer, `/section-templates/${template.id}`),
      403,
      'FORBIDDEN',
    );
    expect((await call('delete', editor, `/section-templates/${template.id}`)).status).toBe(204);
    expectError(
      await call('delete', editor, `/section-templates/${starters[0]?.id ?? ''}`),
      404,
      'NOT_FOUND',
    );
  });
});
