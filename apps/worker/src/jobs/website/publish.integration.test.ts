/**
 * The `site.publish` job (Week 4 plan day 24; D33; review P1 to P6) on a real database and local object storage: a
 * publish makes one immutable version even when the job runs twice, the free address goes live, hidden pages and sections
 * stay out of the snapshot, a rollback publishes an earlier snapshot as a new version, and a changed draft is refused.
 */
import { randomUUIDv7 } from 'node:crypto';
import { siteSnapshotSchema } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import {
  createSitesPublishedStorage,
  storageConfigFromEnv,
  type SitesPublishedStorage,
} from '@marketing-os/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { sitePublishHandler } from './publish.js';

const { database, createBusiness, as, run, base } = createBrainHarness('site-pub');
const config = storageConfigFromEnv(process.env);
if (config?.sitesBucket === undefined) {
  throw new Error('STORAGE_SITES_BUCKET is not set. Copy .env.example and run pnpm storage:setup.');
}
let sites: SitesPublishedStorage;
let handler: ReturnType<typeof sitePublishHandler>;
const DOMAIN = 'sites.test-publish.localhost';

beforeAll(() => {
  // The bucket exists after pnpm storage:setup (CI runs it before the tests).
  sites = createSitesPublishedStorage(config);
  handler = sitePublishHandler({
    storage: { publicUrl: (key) => `https://media.example.test/${key}` },
    sites,
    apiOrigin: 'https://api.example.test',
    platformDomain: DOMAIN,
  });
});
afterAll(() => database.close());

const seo = { title: '', description: '', noIndex: false, shareImage: null };
const hero = (heading: string) => ({ type: 'hero', version: 1, heading });

/** A site with a home page (one visible and one hidden section) and a hidden page. */
async function setUp(business: TestBusiness) {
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
    const page = await db.sitePage.create({
      data: {
        businessId: business.businessId,
        siteId: site.id,
        path: '/',
        title: 'Home',
        menuOrder: 0,
        seo,
        sections: [
          { id: randomUUIDv7(), hidden: false, content: hero('Welcome') },
          { id: randomUUIDv7(), hidden: true, content: hero('Not yet') },
        ],
      },
    });
    await db.sitePage.create({
      data: {
        businessId: business.businessId,
        siteId: site.id,
        path: '/secret',
        title: 'Secret',
        hidden: true,
        seo,
      },
    });
    return { site, pageId: page.id };
  });
}

const publish = (
  business: TestBusiness,
  payload: Record<string, unknown>,
  jobId = `job-${randomUUIDv7()}`,
) =>
  run<{ versionId: string | null; number: number | null }>(
    handler,
    { ...base(business), ...payload },
    undefined,
    jobId,
  );

const read = (business: TestBusiness, siteId: string) =>
  as(business, async () => {
    const db = getContext().db;
    const [site, versions, claims] = await Promise.all([
      db.site.findFirst({ where: { id: siteId } }),
      db.siteVersion.findMany({ where: { siteId }, orderBy: { number: 'asc' } }),
      db.domainClaim.findMany({}),
    ]);
    return { site, versions, claims };
  });

describe('site.publish', () => {
  it('publishes the visible draft once, makes the free address live, and a rerun changes nothing', async () => {
    const business = await createBusiness('publish');
    const { site } = await setUp(business);
    const jobId = `job-${randomUUIDv7()}`;
    const first = await publish(business, { siteId: site.id, draftVersion: 1 }, jobId);
    expect(first.number).toBe(1);
    const again = await publish(business, { siteId: site.id, draftVersion: 1 }, jobId);
    expect(again).toEqual(first);

    const after = await read(business, site.id);
    expect(after.versions).toHaveLength(1);
    // Day 27: the visible pages, for the ad wizard's list of published pages.
    expect(after.versions[0]?.pages).toEqual([{ path: '/', title: 'Home', kind: 'page' }]);
    expect(after.site).toMatchObject({ liveVersionId: first.versionId, publishState: 'idle' });
    expect(after.claims).toMatchObject([
      { domain: `${site.slug}.${DOMAIN}`, status: 'live', siteId: site.id },
    ]);

    const bytes = await sites.getSnapshot(site.id, 1);
    const snapshot = siteSnapshotSchema.parse(
      JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array())),
    );
    expect(snapshot.pages.map((p) => p.path)).toEqual(['/']);
    expect(snapshot.pages[0]?.sections.map((s) => s.content)).toMatchObject([
      { heading: 'Welcome' },
    ]);
    expect(snapshot.menu).toEqual([{ title: 'Home', path: '/' }]);
  });

  it('rolls back by publishing an earlier snapshot again as a new version', async () => {
    const business = await createBusiness('rollback');
    const { site, pageId } = await setUp(business);
    const v1 = await publish(business, { siteId: site.id, draftVersion: 1 });
    await as(business, async () => {
      const db = getContext().db;
      await db.sitePage.update({
        where: { id: pageId },
        data: { sections: [{ id: randomUUIDv7(), hidden: false, content: hero('New words') }] },
      });
      await db.site.update({ where: { id: site.id }, data: { draftVersion: 2 } });
    });
    await publish(business, { siteId: site.id, draftVersion: 2 });
    const back = await publish(business, { siteId: site.id, rollbackToVersionId: v1.versionId });
    expect(back.number).toBe(3);

    const after = await read(business, site.id);
    expect(after.versions.map((v) => [v.number, v.kind, v.rolledBackFrom])).toEqual([
      [1, 'publish', null],
      [2, 'publish', null],
      [3, 'rollback', 1],
    ]);
    expect(after.site?.liveVersionId).toBe(back.versionId);
    const snapshot = siteSnapshotSchema.parse(
      JSON.parse(
        new TextDecoder().decode((await sites.getSnapshot(site.id, 3)) ?? new Uint8Array()),
      ),
    );
    expect(snapshot.versionNumber).toBe(3);
    expect(snapshot.pages[0]?.sections[0]?.content).toMatchObject({ heading: 'Welcome' });
  });

  it('refuses a draft that changed since the request, and says why', async () => {
    const business = await createBusiness('changed');
    const { site } = await setUp(business);
    expect(await publish(business, { siteId: site.id, draftVersion: 5 })).toEqual({
      versionId: null,
      number: null,
    });
    const after = await read(business, site.id);
    expect(after.versions).toHaveLength(0);
    expect(after.site).toMatchObject({ publishState: 'failed', liveVersionId: null });
    expect(after.site?.publishFailure).toContain('changed');
  });
});
