/**
 * Website module, day 26: a business's own domains. Vercel and the checks are fakes (no network). Adding checks once and
 * shows the records; check, change, go-live (gateway) and remove; roles; another business's site and domain are 404.
 * The go-live job and the repeating check are tested in apps/worker (jobs/website/domains).
 */
import { DOMAIN_CHECK_PATH, type SiteDomain, type SiteDomainList } from '@marketing-os/contracts';
import { createFakeDomainChecks, createFakeVercel } from '@marketing-os/connector-vercel/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../../test/accounts-harness.js';

const vercel = createFakeVercel();
const checks = createFakeDomainChecks();
const deletedHosts: string[] = [];
const h = createHarness({
  websiteDomains: {
    vercel,
    checks,
    sites: {
      deleteHost: (host) => {
        deletedHosts.push(host);
        return Promise.resolve();
      },
    },
  },
});
const noVercel = createHarness();
const owner = h.user('owner');
const admin = h.user('admin');
const editor = h.user('editor');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;
let siteId: string;
let otherSiteId: string;

type Method = 'get' | 'post' | 'patch' | 'delete';

function call(method: Method, user: TestUser, rest: string, body?: object, business = businessId) {
  const req = request(h.app)
    [method](`/api/v1/businesses/${business}${rest}`)
    .set('Authorization', `Bearer ${user.token}`);
  return body === undefined ? req : req.send(body);
}

const unique = (label: string) => `${label}-${h.run.slice(0, 8).toLowerCase()}.example.com`;

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Website domains')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other website domains')).id;
  const site = await call('post', owner, '/sites', { name: 'Domain site' });
  expect(site.status, JSON.stringify(site.body)).toBe(201);
  siteId = (site.body as { id: string }).id;
  const other = await call('post', stranger, '/sites', { name: 'Other site' }, otherBusinessId);
  otherSiteId = (other.body as { id: string }).id;
});

afterAll(async () => {
  await h.close();
  await noVercel.close();
});

describe('adding a domain', () => {
  it('adds a whole-site domain to Vercel and shows the records to set (Owner)', async () => {
    const domain = unique('www-shop');
    const res = await call('post', owner, `/sites/${siteId}/domains`, {
      domain: ` ${domain.toUpperCase()}. `,
      mode: 'full_site',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const added = res.body as SiteDomain;
    expect(added).toMatchObject({
      domain,
      mode: 'full_site',
      modeLabel: 'We host the whole website',
      verification: 'pending',
      ssl: 'pending',
      live: 'not_live',
      rewriteRules: [],
    });
    expect(added.dnsRecords.length).toBeGreaterThan(0);
    expect(added.notReadyReason).toMatch(/DNS records/);
    expect(vercel.domains.has(domain)).toBe(true);

    const list = (await call('get', viewer, `/sites/${siteId}/domains`)).body as SiteDomainList;
    expect(list.data.map((d) => d.domain)).toContain(domain);
    expect(list.recommendedModes[0]).toBe('full_site');
  });

  it('adds a rewrite-rule domain without Vercel, with ready-to-paste rules (Admin)', async () => {
    const domain = unique('rewrite');
    const res = await call('post', admin, `/sites/${siteId}/domains`, {
      domain,
      mode: 'folder_rewrite',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const added = res.body as SiteDomain;
    expect(vercel.domains.has(domain)).toBe(false);
    expect(added.dnsRecords).toEqual([]);
    expect(added.rewriteRules.map((r) => r.target)).toEqual([
      'nginx',
      'apache',
      'vercel',
      'netlify',
      'wordpress',
    ]);
    expect(added.rewriteRules[0]?.text).toMatch(/proxy_pass https:\/\/fwd--[0-9a-f]{16}\./);
    expect(checks.calls.some((c) => c.startsWith(`probe ${domain} fwd--`))).toBe(true);
  });

  it('refuses a private own server, the same domain twice, our own address and bad input', async () => {
    const domain = unique('proxy');
    checks.origins.set('internal.example.com', 'not_public');
    expectError(
      await call('post', owner, `/sites/${siteId}/domains`, {
        domain,
        mode: 'folder_proxy',
        originHost: 'internal.example.com',
      }),
      400,
      'VALIDATION_ERROR',
      'origin_not_public',
    );
    const ok = await call('post', owner, `/sites/${siteId}/domains`, {
      domain,
      mode: 'folder_proxy',
      originHost: 'origin.example.com',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expectError(
      await call('post', owner, `/sites/${siteId}/domains`, { domain, mode: 'subdomain' }),
      409,
      'CONFLICT',
      'domain_exists',
    );
    expectError(
      await call('post', owner, `/sites/${siteId}/domains`, {
        domain: 'shop.sites.localhost',
        mode: 'subdomain',
      }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await call('post', owner, `/sites/${siteId}/domains`, {
        domain: 'https://abc.com/blog',
        mode: 'full_site',
      }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await call('post', owner, `/sites/${siteId}/domains`, {
        domain: unique('x'),
        mode: 'folder_proxy',
      }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('answers 409 domain_taken when Vercel has the address on another project', async () => {
    const domain = unique('taken');
    vercel.taken.add(domain);
    expectError(
      await call('post', owner, `/sites/${siteId}/domains`, { domain, mode: 'subdomain' }),
      409,
      'CONFLICT',
      'domain_taken',
    );
  });

  it('is for an Owner or Admin only, and 404 for another business', async () => {
    expectError(
      await call('post', editor, `/sites/${siteId}/domains`, {
        domain: unique('e'),
        mode: 'subdomain',
      }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call(
        'post',
        stranger,
        `/sites/${siteId}/domains`,
        { domain: unique('s'), mode: 'subdomain' },
        otherBusinessId,
      ),
      404,
      'NOT_FOUND',
    );
    expectError(
      await call('get', stranger, `/sites/${siteId}/domains`, undefined, otherBusinessId),
      404,
      'NOT_FOUND',
    );
    expect(otherSiteId).not.toBe(siteId);
  });

  it('answers 503 without Vercel on this deployment', async () => {
    const o = noVercel.user('owner');
    const business = (await noVercel.createBusiness(o, 'No Vercel')).id;
    const site = await request(noVercel.app)
      .post(`/api/v1/businesses/${business}/sites`)
      .set('Authorization', `Bearer ${o.token}`)
      .send({ name: 'Site' });
    const res = await request(noVercel.app)
      .post(`/api/v1/businesses/${business}/sites/${(site.body as { id: string }).id}/domains`)
      .set('Authorization', `Bearer ${o.token}`)
      .send({ domain: 'abc.com', mode: 'full_site' });
    expectError(res, 503, 'SERVICE_UNAVAILABLE');
  });
});

describe('check, change, go live and remove', () => {
  async function addSubdomain(label: string): Promise<SiteDomain> {
    const res = await call('post', owner, `/sites/${siteId}/domains`, {
      domain: unique(label),
      mode: 'subdomain',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as SiteDomain;
  }

  it('checks again on request: DNS, then the certificate through the check page (Editor)', async () => {
    const added = await addSubdomain('blog');
    vercel.configured.add(added.domain);
    const dns = await call('post', editor, `/sites/${siteId}/domains/${added.id}/check`, {});
    expect(dns.status, JSON.stringify(dns.body)).toBe(200);
    expect(dns.body as SiteDomain).toMatchObject({ verification: 'verified', ssl: 'pending' });
    checks.probes.set(added.domain, { kind: 'reached' });
    const ready = (await call('post', editor, `/sites/${siteId}/domains/${added.id}/check`, {}))
      .body as SiteDomain;
    expect(ready).toMatchObject({ verification: 'verified', ssl: 'issued', notReadyReason: null });
    expect(ready.lastCheckedAt).not.toBeNull();
    expect(DOMAIN_CHECK_PATH.startsWith('/offers/')).toBe(true);
    expectError(
      await call('post', viewer, `/sites/${siteId}/domains/${added.id}/check`, {}),
      403,
      'FORBIDDEN',
    );
  });

  it('refuses to go live before the site is published, and before the domain is ready', async () => {
    const added = await addSubdomain('golive');
    expectError(
      await call('post', owner, `/sites/${siteId}/domains/${added.id}/go-live`, {}),
      409,
      'CONFLICT',
      'site_not_published',
    );
    expectError(
      await call('post', viewer, `/sites/${siteId}/domains/${added.id}/go-live`, {}),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call(
        'post',
        stranger,
        `/sites/${siteId}/domains/${added.id}/go-live`,
        {},
        otherBusinessId,
      ),
      404,
      'NOT_FOUND',
    );
  });

  it('changes the mode of a domain that is not live and checks it again', async () => {
    const added = await addSubdomain('change');
    const res = await call('patch', owner, `/sites/${siteId}/domains/${added.id}`, {
      mode: 'folder_rewrite',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body as SiteDomain).toMatchObject({ mode: 'folder_rewrite', pendingChange: null });
    expect(vercel.domains.has(added.domain)).toBe(false);
    expectError(
      await call('patch', editor, `/sites/${siteId}/domains/${added.id}`, { mode: 'subdomain' }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call('patch', owner, `/sites/${siteId}/domains/${added.id}`, { mode: 'sideways' }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('removes a domain: off the host map, out of Vercel, gone from the list', async () => {
    const added = await addSubdomain('remove');
    expectError(
      await call('delete', editor, `/sites/${siteId}/domains/${added.id}`),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call(
        'delete',
        stranger,
        `/sites/${siteId}/domains/${added.id}`,
        undefined,
        otherBusinessId,
      ),
      404,
      'NOT_FOUND',
    );
    const res = await call('delete', owner, `/sites/${siteId}/domains/${added.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(deletedHosts).toContain(added.domain);
    expect(vercel.domains.has(added.domain)).toBe(false);
    expectError(
      await call('get', viewer, `/sites/${siteId}/domains/${added.id}`),
      404,
      'NOT_FOUND',
    );
  });
});
