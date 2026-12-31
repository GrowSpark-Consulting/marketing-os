import { describe, expect, it } from 'vitest';
import { domainCheckBody } from '@marketing-os/contracts';
import { SafeFetchError, type SafeFetcher } from '@marketing-os/core/fetch';
import { createDomainChecks } from './checks.js';

function fetcher(answer: { body?: string; url?: string; error?: SafeFetchError }): SafeFetcher & {
  urls: string[];
} {
  const urls: string[] = [];
  return {
    urls,
    fetch(url) {
      urls.push(String(url));
      if (answer.error !== undefined) return Promise.reject(answer.error);
      return Promise.resolve({
        url: new URL(answer.url ?? String(url)),
        status: 200,
        contentType: 'text/plain',
        body: Buffer.from(answer.body ?? ''),
      });
    },
    close: () => Promise.resolve(),
  };
}

describe('domain checks', () => {
  it('reaches our renderer through the domain over HTTPS', async () => {
    const f = fetcher({ body: `${domainCheckBody('abc.com')}\n` });
    const checks = createDomainChecks({ fetcher: f });
    expect(await checks.probe('abc.com', 'abc.com')).toEqual({ kind: 'reached' });
    expect(f.urls).toEqual(['https://abc.com/offers/.well-known/marketing-os-check']);
  });

  it('tells a wrong answer from no answer', async () => {
    const other = createDomainChecks({ fetcher: fetcher({ body: 'hello' }) });
    expect(await other.probe('abc.com', 'abc.com')).toEqual({ kind: 'wrong_answer' });
    const moved = createDomainChecks({
      fetcher: fetcher({ body: domainCheckBody('abc.com'), url: 'https://evil.example/x' }),
    });
    expect(await moved.probe('abc.com', 'abc.com')).toEqual({ kind: 'wrong_answer' });
    const none = createDomainChecks({
      fetcher: fetcher({ error: new SafeFetchError('unreachable') }),
    });
    expect(await none.probe('abc.com', 'abc.com')).toEqual({ kind: 'unreachable' });
    const notFound = createDomainChecks({
      fetcher: fetcher({ error: new SafeFetchError('http_error', 404) }),
    });
    expect(await notFound.probe('abc.com', 'abc.com')).toEqual({ kind: 'wrong_answer' });
  });

  it('accepts an origin server only when every address is public', async () => {
    const checks = (addresses: string[] | Error) =>
      createDomainChecks({
        fetcher: fetcher({}),
        resolver: () =>
          addresses instanceof Error
            ? Promise.reject(addresses)
            : Promise.resolve(
                addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
              ),
      });
    expect(await checks(['93.184.216.34']).checkOrigin('origin.abc.com')).toBe('public');
    expect(await checks(['93.184.216.34', '10.0.0.5']).checkOrigin('origin.abc.com')).toBe(
      'not_public',
    );
    expect(await checks(['::1']).checkOrigin('origin.abc.com')).toBe('not_public');
    expect(await checks(['169.254.169.254']).checkOrigin('origin.abc.com')).toBe('not_public');
    expect(await checks(new Error('ENOTFOUND')).checkOrigin('origin.abc.com')).toBe('not_found');
  });
});
