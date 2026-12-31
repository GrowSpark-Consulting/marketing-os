/**
 * The domain jobs (Week 4 plan day 26) on a real database and local object storage, with fake Vercel and checks: a domain
 * goes live after its site is published and every mode gets its host map entry; mode 2 whose own server is not public
 * does not go live; the repeating check updates the state and sets its next run; `site.offline` and the eraser take every
 * host off the map.
 */
import { randomUUIDv7 } from 'node:crypto';
import { hostMapEntrySchema, type HostMapEntry } from '@marketing-os/contracts';
import { rewriteHostFor } from '@marketing-os/connector-vercel';
import { createFakeDomainChecks, createFakeVercel } from '@marketing-os/connector-vercel/testing';
import { getContext } from '@marketing-os/core';
import { domainCheckJob, scheduleTask } from '@marketing-os/queue';
import {
  createSitesPublishedReader,
  createSitesPublishedStorage,
  storageConfigFromEnv,
  type SitesPublishedReader,
} from '@marketing-os/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import {
  CHECK_INTERVALS,
  domainCheckHandler,
  domainGoLiveHandler,
  siteOfflineHandler,
  websiteBusinessEraser,
  type DomainJobDependencies,
} from './domains.js';
import { sitePublishHandler } from './publish.js';

const { database, createBusiness, as, run, base } = createBrainHarness('site-dom');
const config = storageConfigFromEnv(process.env);
if (config?.sitesBucket === undefined) {
  throw new Error('STORAGE_SITES_BUCKET is not set. Copy .env.example and run pnpm storage:setup.');
}
const PLATFORM = 'sites.test-domains.localhost';
const vercel = createFakeVercel();
const checks = createFakeDomainChecks();
const NOW = new Date('2026-12-31T10:00:00.000Z');
let deps: DomainJobDependencies;
let reader: SitesPublishedReader;
let publishHandler: ReturnType<typeof sitePublishHandler>;

beforeAll(() => {
  const sites = createSitesPublishedStorage(config);
  deps = { sites, checks, vercel, platformDomain: PLATFORM, now: () => NOW };
  reader = createSitesPublishedReader({
    endpoint: config.endpoint,
    region: config.region,
    bucket: config.sitesBucket ?? '',
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  publishHandler = sitePublishHandler({
    storage: { publicUrl: (key) => `https://media.example.test/${key}` },
    sites,
    apiOrigin: 'https://api.example.test',
    platformDomain: PLATFORM,
  });
});
afterAll(() => database.close());

const tag = () => randomUUIDv7().slice(-8);

async function hostEntry(host: string): Promise<HostMapEntry | null> {
  const bytes = await reader.getHost(host);
  return bytes === null
    ? null
    : hostMapEntrySchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
}

/** A published site with one page. */
async function publishedSite(business: TestBusiness) {
  const site = await as(business, async () => {
    const db = getContext().db;
    const created = await db.site.create({
      data: {
        businessId: business.businessId,
        name: 'Clinic',
        slug: `clinic-${tag()}`,
        theme: { primaryColor: '#0f6cbd', accentColor: '#c4314b', font: 'inter', logo: null },
      },
    });
    await db.sitePage.create({
      data: {
        businessId: business.businessId,
        siteId: created.id,
        path: '/',
        title: 'Home',
        menuOrder: 0,
        seo: { title: '', description: '', noIndex: false, shareImage: null },
        sections: [
          {
            id: randomUUIDv7(),
            hidden: false,
            content: { type: 'hero', version: 1, heading: 'Hi' },
          },
        ],
      },
    });
    return created;
  });
  await run(publishHandler, { ...base(business), siteId: site.id, draftVersion: 1 });
  return site;
}

async function addDomain(
  business: TestBusiness,
  siteId: string,
  data: {
    domain: string;
    mode: 'full_site' | 'folder_proxy' | 'folder_rewrite' | 'subdomain';
    originHost?: string;
  },
  ready = true,
) {
  return as(business, () =>
    getContext().db.siteDomain.create({
      data: {
        businessId: business.businessId,
        siteId,
        domain: data.domain,
        mode: data.mode,
        originHost: data.originHost ?? null,
        verification: ready ? 'verified' : 'pending',
        ssl: ready ? 'issued' : 'pending',
        live: 'going_live',
      },
    }),
  );
}

const goLive = (business: TestBusiness, domainId: string) =>
  run<{ live: boolean }>(domainGoLiveHandler(deps), { ...base(business), domainId });

const row = (business: TestBusiness, id: string) =>
  as(business, () => getContext().db.siteDomain.findFirst({ where: { id } }));

describe('domain.go_live', () => {
  it('puts a whole-site domain live and makes it the canonical address of every host', async () => {
    const business = await createBusiness('golive');
    const site = await publishedSite(business);
    const domain = `www.clinic-${tag()}.example.com`;
    const added = await addDomain(business, site.id, { domain, mode: 'full_site' });
    expect(await goLive(business, added.id)).toEqual({ live: true });
    expect(await row(business, added.id)).toMatchObject({ live: 'live', approvalId: null });
    expect(await hostEntry(domain)).toMatchObject({
      siteId: site.id,
      versionNumber: 1,
      serve: 'full_site',
      canonicalOrigin: `https://${domain}`,
    });
    expect(await hostEntry(`${site.slug}.${PLATFORM}`)).toMatchObject({
      canonicalOrigin: `https://${domain}`,
    });
    // Run again: still live, nothing else.
    expect(await goLive(business, added.id)).toEqual({ live: true });
  });

  it('writes folder entries for mode 2 (with the own server) and mode 3 (our host for the domain)', async () => {
    const business = await createBusiness('folders');
    const site = await publishedSite(business);
    const proxied = `proxied-${tag()}.example.com`;
    const rewritten = `rewritten-${tag()}.example.com`;
    const two = await addDomain(business, site.id, {
      domain: proxied,
      mode: 'folder_proxy',
      originHost: 'origin.example.com',
    });
    const three = await addDomain(business, site.id, { domain: rewritten, mode: 'folder_rewrite' });
    await goLive(business, two.id);
    await goLive(business, three.id);
    expect(await hostEntry(proxied)).toMatchObject({
      serve: 'folder',
      originHost: 'origin.example.com',
      canonicalOrigin: `https://${proxied}`,
    });
    expect(await hostEntry(rewriteHostFor(rewritten, PLATFORM))).toMatchObject({
      serve: 'folder',
      originHost: null,
      canonicalOrigin: `https://${rewritten}`,
    });
  });

  it('does not go live when the own server is no longer public, or the site is not published', async () => {
    const business = await createBusiness('refused');
    const site = await publishedSite(business);
    const domain = `private-${tag()}.example.com`;
    checks.origins.set('private-origin.example.com', 'not_public');
    const added = await addDomain(business, site.id, {
      domain,
      mode: 'folder_proxy',
      originHost: 'private-origin.example.com',
    });
    expect(await goLive(business, added.id)).toEqual({ live: false });
    expect(await row(business, added.id)).toMatchObject({
      live: 'not_live',
      verification: 'failed',
    });
    expect(await hostEntry(domain)).toBeNull();

    const unpublished = await as(business, () =>
      getContext().db.site.create({
        data: {
          businessId: business.businessId,
          name: 'Draft only',
          slug: `draft-${tag()}`,
          theme: { primaryColor: '#0f6cbd', accentColor: '#c4314b', font: 'inter', logo: null },
        },
      }),
    );
    const draft = await addDomain(business, unpublished.id, {
      domain: `draft-${tag()}.example.com`,
      mode: 'subdomain',
    });
    expect(await goLive(business, draft.id)).toEqual({ live: false });
    expect(await row(business, draft.id)).toMatchObject({ live: 'not_live' });
  });
});

describe('domain.check', () => {
  it('checks every domain of the business and comes back in 5 minutes while one is not ready', async () => {
    const business = await createBusiness('check');
    const site = await publishedSite(business);
    const domain = `check-${tag()}.example.com`;
    const added = await addDomain(business, site.id, { domain, mode: 'subdomain' }, false);
    await as(business, () =>
      getContext().db.siteDomain.updateMany({
        where: { id: added.id },
        data: { live: 'not_live' },
      }),
    );
    const task = await as(business, () =>
      getContext().db.$transaction((tx) =>
        scheduleTask(
          tx,
          domainCheckJob,
          { businessId: business.businessId, correlationId: 'corr-check' },
          { runAt: NOW, module: 'website', title: 'Check website domains', hidden: true },
        ),
      ),
    );
    const result = await run<{ checked: number; nextRunAt: string | null }>(
      domainCheckHandler(deps),
      { ...base(business), scheduledTaskId: task.taskId },
      undefined,
      task.jobId,
    );
    expect(result).toEqual({
      checked: 1,
      nextRunAt: new Date(NOW.getTime() + CHECK_INTERVALS.waitingMs).toISOString(),
    });
    const after = await row(business, added.id);
    expect(after?.lastCheckedAt?.toISOString()).toBe(NOW.toISOString());
    expect(Array.isArray(after?.dnsRecords)).toBe(true);
    const repeated = await as(business, () =>
      getContext().db.scheduledTask.findFirst({ where: { id: task.taskId } }),
    );
    expect(repeated).toMatchObject({ status: 'scheduled' });
  });
});

describe('taking a business offline', () => {
  it('site.offline and the eraser take every host off the map, and are safe to repeat', async () => {
    const business = await createBusiness('offline');
    const site = await publishedSite(business);
    const domain = `gone-${tag()}.example.com`;
    const added = await addDomain(business, site.id, { domain, mode: 'subdomain' });
    vercel.domains.set(domain, {
      name: domain,
      apexName: 'example.com',
      verified: true,
      verification: [],
    });
    await goLive(business, added.id);
    expect(await hostEntry(domain)).not.toBeNull();

    await run(siteOfflineHandler(deps), base(business));
    expect(await hostEntry(domain)).toBeNull();
    expect(await hostEntry(`${site.slug}.${PLATFORM}`)).toBeNull();

    const eraser = websiteBusinessEraser(deps);
    expect(
      await as(business, () =>
        eraser.stop({ force: false, requestedAt: NOW, requestedByUserId: business.userId }),
      ),
    ).toBe('done');
    expect(
      await as(business, () =>
        eraser.stop({ force: true, requestedAt: NOW, requestedByUserId: business.userId }),
      ),
    ).toBe('done');
    expect(vercel.domains.has(domain)).toBe(false);
  });
});
