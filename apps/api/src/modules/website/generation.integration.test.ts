/**
 * Website module, day 24: AI generation (the gateway action `site.generate`) and Write with AI for one section. Success,
 * invalid input, wrong role and another business (404) for each route; the heavy-task notice (428), one generation at a
 * time (409 `generation_running`), and a proposal that keeps the section's pictures and saves nothing. Real PostgreSQL,
 * fake AI provider.
 */
import type {
  Page,
  SiteGeneration,
  Site,
  SitePageList,
  WriteSectionWithAiResponse,
} from '@marketing-os/contracts';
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

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Website AI')).id;
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other website AI')).id;
});

afterAll(() => h.close());

type Method = 'get' | 'post' | 'patch';
function call(method: Method, user: TestUser, rest: string, body?: object, business = businessId) {
  const req = request(h.app)
    [method](`/api/v1/businesses/${business}${rest}`)
    .set('Authorization', `Bearer ${user.token}`);
  return body === undefined ? req : req.send(body);
}

async function newSite(name: string): Promise<Site> {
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

describe('AI generation', () => {
  it('asks to confirm the heavy task first, then queues one generation for the empty pages', async () => {
    const site = await newSite('Generated site');
    const first = await call('post', editor, `/sites/${site.id}/generate`, { draftVersion: 1 });
    expectError(first, 428, 'AI_CONFIRM_REQUIRED', 'confirm_required');
    const estimate = (first.body as { error: { details: { estimate: { units: number } } } }).error
      .details.estimate;
    // Home, About, Services and Contact: the Brain has no services yet.
    expect(estimate.units).toBe(4);

    const queued = await call('post', editor, `/sites/${site.id}/generate`, {
      draftVersion: 1,
      confirmed: true,
      instruction: 'We only treat children',
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(202);
    const generation = queued.body as SiteGeneration;
    expect(generation).toMatchObject({ state: 'queued', pagesPlanned: 4, pagesWritten: 0 });

    const read = await call('get', viewer, `/sites/${site.id}/generation`);
    expect(read.status).toBe(200);
    expect((read.body as SiteGeneration).id).toBe(generation.id);

    const again = await call('post', owner, `/sites/${site.id}/generate`, {
      draftVersion: 1,
      confirmed: true,
    });
    expectError(again, 409, 'CONFLICT', 'generation_running');
  });

  it('refuses a stale draft version, invalid input and a viewer', async () => {
    const site = await newSite('Stale site');
    expectError(
      await call('post', owner, `/sites/${site.id}/generate`, { draftVersion: 2, confirmed: true }),
      409,
      'CONFLICT',
      'draft_changed',
    );
    expectError(
      await call('post', owner, `/sites/${site.id}/generate`, {
        draftVersion: 1,
        instruction: 'x'.repeat(501),
      }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await call('post', viewer, `/sites/${site.id}/generate`, {
        draftVersion: 1,
        confirmed: true,
      }),
      403,
      'FORBIDDEN',
    );
  });

  it('has no generation for a new site, and another business’s site is 404', async () => {
    const site = await newSite('Quiet site');
    expectError(await call('get', owner, `/sites/${site.id}/generation`), 404, 'NOT_FOUND');
    expectError(
      await call(
        'post',
        stranger,
        `/sites/${site.id}/generate`,
        { draftVersion: 1, confirmed: true },
        otherBusinessId,
      ),
      404,
      'NOT_FOUND',
    );
    expectError(
      await call('get', stranger, `/sites/${site.id}/generation`, undefined, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });
});

describe('Write with AI for one section', () => {
  it('answers a proposal with the same type and saves nothing', async () => {
    const site = await newSite('Rewritten site');
    const home = await homeOf(site);
    const added = await call('post', owner, `/sites/${site.id}/pages/${home.id}/sections`, {
      draftVersion: 1,
      content: {
        type: 'hero',
        version: 1,
        heading: 'Welcome',
        primaryButton: { label: 'Book', href: '/book' },
      },
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const page = added.body as Page;
    const section = page.sections[0];
    if (section === undefined) throw new Error('no section');

    h.aiProvider.answerJson({
      heading: 'Gentle care for small smiles',
      subheading: 'A dentist children like to visit.',
      paragraphs: [],
      items: [],
      buttonLabel: 'Book a visit',
    });
    const res = await call(
      'post',
      editor,
      `/sites/${site.id}/pages/${home.id}/sections/${section.id}/write-with-ai`,
      { draftVersion: page.siteDraftVersion, instruction: 'Speak to parents' },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const proposal = res.body as WriteSectionWithAiResponse;
    expect(proposal.content).toMatchObject({
      type: 'hero',
      heading: 'Gentle care for small smiles',
      primaryButton: { label: 'Book a visit', href: '/book' },
    });

    const after = await homeOf(site);
    expect(after.sections[0]?.content).toMatchObject({ heading: 'Welcome' });
    expect(after.siteDraftVersion).toBe(page.siteDraftVersion);
  });

  it('refuses customer quotes, a stale version, a viewer and another business', async () => {
    const site = await newSite('Quotes site');
    const home = await homeOf(site);
    const added = await call('post', owner, `/sites/${site.id}/pages/${home.id}/sections`, {
      draftVersion: 1,
      content: {
        type: 'testimonials',
        version: 1,
        items: [{ quote: 'Lovely staff.', name: 'Asha' }],
      },
    });
    const page = added.body as Page;
    const sectionId = page.sections[0]?.id ?? '';
    const path = `/sites/${site.id}/pages/${home.id}/sections/${sectionId}/write-with-ai`;
    const body = { draftVersion: page.siteDraftVersion, instruction: 'Shorter' };
    expectError(await call('post', owner, path, body), 400, 'VALIDATION_ERROR');
    expectError(
      await call('post', owner, path, { ...body, draftVersion: 1 }),
      409,
      'CONFLICT',
      'draft_changed',
    );
    expectError(
      await call('post', owner, path, { draftVersion: page.siteDraftVersion }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await call('post', viewer, path, body), 403, 'FORBIDDEN');
    expectError(await call('post', stranger, path, body, otherBusinessId), 404, 'NOT_FOUND');
  });
});
