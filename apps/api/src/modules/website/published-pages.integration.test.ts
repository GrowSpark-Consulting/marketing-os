/**
 * Website module, day 27: the pages visitors can open now, for the ad wizard. The live versions are made by hand as the
 * publish job leaves them (the job is tested in apps/worker). Landing and campaign pages by default, on the live own
 * domain when there is one; another business's pages never show.
 */
import { randomUUID } from 'node:crypto';
import type { PublishedPageLinkList, Site } from '@marketing-os/contracts';
import { asSystemIn } from '@marketing-os/gateway';
import { getContext } from '@marketing-os/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;
let site: Site;
let plainSite: Site;

function call(user: TestUser, query = '', business = businessId) {
  return request(h.app)
    .get(`/api/v1/businesses/${business}/published-pages${query}`)
    .set('Authorization', `Bearer ${user.token}`);
}

async function newSite(user: TestUser, business: string, name: string): Promise<Site> {
  const res = await request(h.app)
    .post(`/api/v1/businesses/${business}/sites`)
    .set('Authorization', `Bearer ${user.token}`)
    .send({ name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Site;
}

const pages = [
  { path: '/', title: 'Home', kind: 'page' },
  { path: '/offers/check-up', title: 'Free check-up', kind: 'landing' },
  { path: '/offers/winter', title: 'Winter campaign', kind: 'campaign' },
];

async function makeLive(business: string, siteId: string, liveDomain: string | null) {
  await asSystemIn(h.database, business, `test-${randomUUID()}`, async () => {
    const db = getContext().db;
    const version = await db.siteVersion.create({
      data: {
        businessId: business,
        siteId,
        number: 1,
        contentHash: '0'.repeat(64),
        snapshotKey: `sites/${siteId}/versions/1.json`,
        pageCount: pages.length,
        pages,
        publishedByKind: 'member',
        jobId: `test-${randomUUID()}`,
      },
    });
    await db.site.updateMany({ where: { id: siteId }, data: { liveVersionId: version.id } });
    if (liveDomain !== null) {
      await db.siteDomain.create({
        data: { businessId: business, siteId, domain: liveDomain, mode: 'subdomain', live: 'live' },
      });
      await db.siteDomain.create({
        data: {
          businessId: business,
          siteId,
          domain: `www.${liveDomain}`,
          mode: 'full_site',
          live: 'not_live',
        },
      });
    }
  });
}

const domain = `go-${h.run.slice(0, 8).toLowerCase()}.example.com`;

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Published pages')).id;
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other published pages')).id;
  site = await newSite(owner, businessId, 'Clinic site');
  plainSite = await newSite(owner, businessId, 'Free address site');
  await newSite(owner, businessId, 'Never published');
  await makeLive(businessId, site.id, domain);
  await makeLive(businessId, plainSite.id, null);
  const other = await newSite(stranger, otherBusinessId, 'Other site');
  await makeLive(otherBusinessId, other.id, null);
});

afterAll(() => h.close());

describe('published pages', () => {
  it('lists the landing and campaign pages of live sites, on the live domain or the free address', async () => {
    const res = await call(viewer);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { data } = res.body as PublishedPageLinkList;
    expect(data.map((p) => [p.siteName, p.url])).toEqual([
      ['Clinic site', `https://${domain}/offers/check-up`],
      ['Clinic site', `https://${domain}/offers/winter`],
      ['Free address site', `${plainSite.freeAddress}/offers/check-up`],
      ['Free address site', `${plainSite.freeAddress}/offers/winter`],
    ]);
  });

  it('lists every page with kind=all, and refuses another kind', async () => {
    const res = await call(owner, '?kind=all');
    expect(
      (res.body as PublishedPageLinkList).data.filter((p) => p.siteId === site.id),
    ).toHaveLength(3);
    expectError(await call(owner, '?kind=page'), 400, 'VALIDATION_ERROR');
  });

  it("another business's member sees only their own pages", async () => {
    expectError(await call(stranger), 404, 'NOT_FOUND');
    const theirs = await call(stranger, '', otherBusinessId);
    expect(
      (theirs.body as PublishedPageLinkList).data.every((p) => p.siteName === 'Other site'),
    ).toBe(true);
  });
});
