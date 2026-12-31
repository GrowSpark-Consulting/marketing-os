import { describe, expect, it } from 'vitest';
import { createVercelDomains } from './client.js';
import { rewriteHostFor } from './checks.js';
import { vercelConfigFromEnv } from './from-env.js';

interface Seen {
  method: string;
  url: string;
  auth: string | null;
  body: string | null;
}

function fakeFetch(answers: { status: number; body?: unknown }[]) {
  const seen: Seen[] = [];
  const impl: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    seen.push({
      method: init?.method ?? 'GET',
      url: input instanceof Request ? input.url : input.toString(),
      auth: headers.get('authorization'),
      body: typeof init?.body === 'string' ? init.body : null,
    });
    const answer = answers.shift() ?? { status: 500 };
    return Promise.resolve(
      new Response(answer.body === undefined ? '' : JSON.stringify(answer.body), {
        status: answer.status,
      }),
    );
  };
  return { seen, impl };
}

const CONFIG = { token: 'secret-token', projectId: 'prj_sites', teamId: 'team_1' };

describe('Vercel domains', () => {
  it('adds a domain to the sites project with the token and team', async () => {
    const { seen, impl } = fakeFetch([
      {
        status: 200,
        body: {
          name: 'abc.com',
          apexName: 'abc.com',
          projectId: 'prj_sites',
          verified: false,
          verification: [
            { type: 'TXT', domain: '_vercel.abc.com', value: 'vc-domain-verify=x', reason: 'r' },
          ],
        },
      },
    ]);
    const domain = await createVercelDomains(CONFIG, impl).addDomain('abc.com');
    expect(domain).toEqual({
      name: 'abc.com',
      apexName: 'abc.com',
      verified: false,
      verification: [{ type: 'TXT', domain: '_vercel.abc.com', value: 'vc-domain-verify=x' }],
    });
    expect(seen[0]).toEqual({
      method: 'POST',
      url: 'https://api.vercel.com/v10/projects/prj_sites/domains?teamId=team_1',
      auth: 'Bearer secret-token',
      body: '{"name":"abc.com"}',
    });
  });

  it('reads the domain back when the project already has it, and refuses one taken elsewhere', async () => {
    const again = fakeFetch([
      { status: 409, body: { error: { code: 'domain_already_in_use', message: 'x' } } },
      { status: 200, body: { name: 'abc.com', apexName: 'abc.com', verified: true } },
    ]);
    await expect(
      createVercelDomains(CONFIG, again.impl).addDomain('abc.com'),
    ).resolves.toMatchObject({
      verified: true,
    });

    const taken = fakeFetch([{ status: 409 }, { status: 404 }]);
    await expect(
      createVercelDomains(CONFIG, taken.impl).addDomain('abc.com'),
    ).rejects.toMatchObject({
      status: 409,
      details: { reason: 'domain_taken' },
    });
  });

  it('maps a busy or failing Vercel to 503 and our own token problems to 500, without Vercel text or the token', async () => {
    const busy = fakeFetch([{ status: 429, body: { error: { message: 'slow down secret' } } }]);
    const error = await createVercelDomains(CONFIG, busy.impl)
      .getConfig('abc.com')
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 503 });
    expect(JSON.stringify(error)).not.toContain('secret');
    expect((error as Error).message).not.toContain('slow down');

    const unauthorised = fakeFetch([{ status: 401 }]);
    await expect(
      createVercelDomains(CONFIG, unauthorised.impl).getDomain('abc.com'),
    ).rejects.toMatchObject({ status: 500 });
  });

  it('reads the records to show from the configuration (rank 1)', async () => {
    const { impl } = fakeFetch([
      {
        status: 200,
        body: {
          misconfigured: true,
          configuredBy: null,
          acceptedChallenges: [],
          recommendedIPv4: [
            { rank: 2, value: ['1.1.1.1'] },
            { rank: 1, value: ['76.76.21.21'] },
          ],
          recommendedCNAME: [{ rank: 1, value: 'abc.vercel-dns-017.com.' }],
        },
      },
    ]);
    expect(await createVercelDomains(CONFIG, impl).getConfig('abc.com')).toEqual({
      misconfigured: true,
      ipv4: '76.76.21.21',
      cname: 'abc.vercel-dns-017.com.',
    });
  });

  it('reports why verification has not passed yet', async () => {
    const { impl } = fakeFetch([
      { status: 400, body: { error: { code: 'missing_txt_record', message: 'No TXT record' } } },
    ]);
    expect(await createVercelDomains(CONFIG, impl).verifyDomain('abc.com')).toEqual({
      verified: false,
      code: 'missing_txt_record',
    });
  });

  it('removes a domain, also one that is already gone', async () => {
    const { seen, impl } = fakeFetch([{ status: 404 }]);
    await createVercelDomains({ ...CONFIG, teamId: null }, impl).removeDomain('www.abc.com');
    expect(seen[0]?.method).toBe('DELETE');
    expect(seen[0]?.url).toBe('https://api.vercel.com/v9/projects/prj_sites/domains/www.abc.com');
  });

  it('reads its config from the environment, and is off without a token or project', () => {
    expect(
      vercelConfigFromEnv({
        VERCEL_API_TOKEN: 't',
        VERCEL_SITES_PROJECT_ID: 'p',
        VERCEL_TEAM_ID: '',
      }),
    ).toEqual({ token: 't', projectId: 'p', teamId: null });
    expect(vercelConfigFromEnv({ VERCEL_API_TOKEN: 't' })).toBeNull();
  });

  it('gives each rewrite-rule domain a host of its own that no slug can have', () => {
    const host = rewriteHostFor('abc.com', 'sites.example.com');
    expect(host).toMatch(/^fwd--[0-9a-f]{16}\.sites\.example\.com$/);
    expect(rewriteHostFor('abc.com', 'sites.example.com')).toBe(host);
    expect(rewriteHostFor('abd.com', 'sites.example.com')).not.toBe(host);
  });
});
