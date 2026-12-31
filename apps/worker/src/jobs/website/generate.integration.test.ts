/**
 * The `site.generate` job (Week 4 plan day 24) on a real database with the fake AI provider: the draft gets its pages
 * in one change, a section that does not fit is left out and counted, pages that have sections are kept, a re-run
 * after it finished writes nothing, and a final failure leaves the draft as it was.
 */
import { randomUUIDv7 } from 'node:crypto';
import { getContext } from '@marketing-os/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { siteGenerateHandler } from './generate.js';

const { database, provider, ai, createBusiness, as, run, base } = createBrainHarness('site-gen');
const handler = siteGenerateHandler({ ai });

afterEach(() => {
  provider.reset();
});
afterAll(() => database.close());

const text = (part: Record<string, unknown> = {}) => ({
  heading: null,
  subheading: null,
  paragraphs: [],
  items: [],
  buttonLabel: null,
  ...part,
});

/** A site with a home page that already has one section, and a queued generation. */
async function setUp(business: TestBusiness, replaceExisting = false) {
  return as(business, async () => {
    const db = getContext().db;
    const site = await db.site.create({
      data: {
        businessId: business.businessId,
        name: 'Clinic',
        slug: `clinic-${randomUUIDv7().slice(-8)}`,
        theme: { primaryColor: '#0f6cbd', accentColor: '#c4314b', font: 'inter', logo: null },
      },
    });
    await db.sitePage.create({
      data: {
        businessId: business.businessId,
        siteId: site.id,
        path: '/',
        title: 'Home',
        menuOrder: 0,
        seo: { title: '', description: '', noIndex: false, shareImage: null },
        sections: [
          {
            id: randomUUIDv7(),
            hidden: false,
            content: { type: 'hero', version: 1, heading: 'Mine' },
          },
        ],
      },
    });
    const generation = await db.siteGeneration.create({
      data: {
        businessId: business.businessId,
        siteId: site.id,
        replaceExisting,
        instruction: 'Short words',
      },
    });
    return { siteId: site.id, generationId: generation.id };
  });
}

const runGenerate = (
  business: TestBusiness,
  generationId: string,
  attempt?: { attemptsMade: number; maxAttempts: number },
) =>
  run<{ pagesWritten: number; sectionsLeftEmpty: number }>(
    handler,
    { ...base(business), generationId },
    attempt,
    `site-generate-${generationId}`,
  );

const state = (business: TestBusiness, siteId: string, generationId: string) =>
  as(business, async () => {
    const db = getContext().db;
    const [site, pages, generation, activity] = await Promise.all([
      db.site.findFirst({ where: { id: siteId } }),
      db.sitePage.findMany({ where: { siteId }, orderBy: { path: 'asc' } }),
      db.siteGeneration.findFirst({ where: { id: generationId } }),
      db.activityLog.findMany({ where: { action: 'site.generated' } }),
    ]);
    return { site, pages, generation, activity };
  });

describe('site.generate', () => {
  it('writes the missing pages in one change and keeps the page that has sections', async () => {
    const business = await createBusiness('writes');
    const { siteId, generationId } = await setUp(business);
    const page = {
      sections: [
        { type: 'hero', ...text({ heading: 'Care close to home', buttonLabel: 'Book' }) },
        { type: 'text', ...text({ heading: 'Only a heading' }) },
      ],
    };
    // About, Services, Contact (the home page has sections; the Brain has no services).
    provider.answerJson(page, page, page);

    const result = await runGenerate(business, generationId);
    expect(result).toEqual({ pagesWritten: 3, sectionsLeftEmpty: 3 });

    const after = await state(business, siteId, generationId);
    expect(after.site?.draftVersion).toBe(2);
    expect(after.pages.map((p) => [p.path, p.menuOrder])).toEqual([
      ['/', 0],
      ['/about', 1],
      ['/contact', 3],
      ['/services', 2],
    ]);
    const home = after.pages.find((p) => p.path === '/');
    expect(home?.sections).toMatchObject([{ content: { heading: 'Mine' } }]);
    const contact = after.pages.find((p) => p.path === '/contact');
    expect(
      (contact?.sections as { content: { type: string } }[]).map((s) => s.content.type),
    ).toEqual(['hero', 'contact_details']);
    expect(after.generation).toMatchObject({ state: 'done', pagesPlanned: 3, pagesWritten: 3 });
    expect(after.activity).toHaveLength(1);
    // Only the business's facts went in, quoted; the wish too.
    expect(provider.calls.at(-1)?.input).toContain('<<<WISH>>>');

    // A re-run after it finished writes nothing.
    await runGenerate(business, generationId);
    expect((await state(business, siteId, generationId)).site?.draftVersion).toBe(2);
  });

  it('leaves the draft as it was when the AI fails for good', async () => {
    const business = await createBusiness('fails');
    const { siteId, generationId } = await setUp(business, true);
    provider.failWith('unavailable');
    await expect(
      runGenerate(business, generationId, { attemptsMade: 2, maxAttempts: 3 }),
    ).rejects.toThrow();
    const after = await state(business, siteId, generationId);
    expect(after.site?.draftVersion).toBe(1);
    expect(after.pages).toHaveLength(1);
    expect(after.generation).toMatchObject({ state: 'failed' });
    expect(after.generation?.failureReason).toContain('Nothing was changed');
  });
});
