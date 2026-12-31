import { describe, expect, it } from 'vitest';
import { domainCheckBody } from '@marketing-os/contracts';
import { rewriteHostFor } from './checks.js';
import { checkDomainState } from './state.js';
import { createFakeDomainChecks, createFakeVercel } from './testing.js';

const PLATFORM = 'sites.example.com';

function setup() {
  const vercel = createFakeVercel();
  const checks = createFakeDomainChecks();
  return { vercel, checks, deps: { vercel, checks, platformDomain: PLATFORM } };
}

describe('checkDomainState', () => {
  it('shows the A record and the www record of a whole-site apex domain, then reports it ready', async () => {
    const { vercel, checks, deps } = setup();
    const target = { domain: 'abc.com', mode: 'full_site' as const, originHost: null };
    const first = await checkDomainState(deps, target);
    expect(first).toEqual({
      verification: 'pending',
      ssl: 'pending',
      origin: null,
      dnsRecords: [
        { type: 'A', name: '@', value: '76.76.21.21', status: 'missing' },
        { type: 'CNAME', name: 'www', value: 'cname.vercel-dns.com.', status: 'missing' },
      ],
    });
    expect(vercel.calls).toContain('add www.abc.com -> abc.com');

    vercel.configured.add('abc.com');
    vercel.configured.add('www.abc.com');
    const dnsDone = await checkDomainState(deps, target);
    expect(dnsDone.verification).toBe('verified');
    expect(dnsDone.ssl).toBe('pending');

    checks.probes.set('abc.com', { kind: 'reached' });
    const ready = await checkDomainState(deps, target);
    expect(ready.ssl).toBe('issued');
    expect(ready.dnsRecords.every((r) => r.status === 'ok')).toBe(true);
    expect(checks.calls).toContain('probe abc.com abc.com');
  });

  it('asks for the TXT record when another Vercel account has the domain', async () => {
    const { vercel, deps } = setup();
    vercel.needsTxt.add('blog.abc.com');
    const state = await checkDomainState(deps, {
      domain: 'blog.abc.com',
      mode: 'subdomain',
      originHost: null,
    });
    expect(state.dnsRecords).toEqual([
      { type: 'CNAME', name: 'blog', value: 'cname.vercel-dns.com.', status: 'missing' },
      {
        type: 'TXT',
        name: '_vercel',
        value: 'vc-domain-verify=blog.abc.com,abc123',
        status: 'missing',
      },
    ]);
    expect(vercel.calls).not.toContain('add www.blog.abc.com -> blog.abc.com');
  });

  it('fails mode 2 when the client server is not public', async () => {
    const { vercel, checks, deps } = setup();
    vercel.configured.add('abc.com');
    checks.origins.set('origin.abc.com', 'not_public');
    const state = await checkDomainState(deps, {
      domain: 'abc.com',
      mode: 'folder_proxy',
      originHost: 'origin.abc.com',
    });
    expect(state).toMatchObject({ verification: 'failed', ssl: 'pending', origin: 'not_public' });
  });

  it('checks a rewrite rule through the domain, for our host of it, without Vercel', async () => {
    const { vercel, checks, deps } = setup();
    const ourHost = rewriteHostFor('abc.com', PLATFORM);
    const target = { domain: 'abc.com', mode: 'folder_rewrite' as const, originHost: null };
    expect((await checkDomainState(deps, target)).verification).toBe('pending');
    checks.probes.set('abc.com', { kind: 'reached' });
    expect(await checkDomainState(deps, target)).toEqual({
      verification: 'verified',
      ssl: 'issued',
      dnsRecords: [],
      origin: null,
    });
    expect(checks.calls).toContain(`probe abc.com ${ourHost}`);
    expect(vercel.calls).toEqual([]);
    expect(domainCheckBody(ourHost)).toContain('fwd--');
  });

  it('answers 503 for a Vercel mode when the deployment has no Vercel token', async () => {
    const { checks } = setup();
    await expect(
      checkDomainState(
        { vercel: null, checks, platformDomain: PLATFORM },
        { domain: 'abc.com', mode: 'full_site', originHost: null },
      ),
    ).rejects.toMatchObject({ status: 503 });
  });
});
