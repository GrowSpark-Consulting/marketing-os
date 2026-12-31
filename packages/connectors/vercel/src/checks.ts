/**
 * Whether a customer's domain reaches our renderer, and whether their own server is public (Week 4 plan day 26; review D2,
 * D3). Both go through the safe fetcher of `@marketing-os/core/fetch`: every address a name resolves to must be public, and
 * the address that was checked is the one connected to.
 *
 * The check page: the renderer answers `DOMAIN_CHECK_PATH` (contracts) on every host with `domainCheckBody(host)`, the host
 * it was asked for. Fetched over HTTPS through the customer's domain, it proves three things at once: DNS (or the rewrite
 * rule) sends the path to us, the certificate is valid, and, for a rewrite rule, which of our hosts it forwards to.
 */
import { createHash } from 'node:crypto';
import { DOMAIN_CHECK_PATH, domainCheckBody } from '@marketing-os/contracts';
import {
  isPublicAddress,
  SafeFetchError,
  systemResolver,
  type Resolver,
  type SafeFetcher,
} from '@marketing-os/core/fetch';

export type ProbeResult =
  /** Our renderer answered over HTTPS for the expected host. */
  | { kind: 'reached' }
  /** Something answered, but not our renderer for this host (another site, a redirect, an error page). */
  | { kind: 'wrong_answer' }
  /** No HTTPS answer: DNS not set yet, no certificate yet, a private address, a timeout. */
  | { kind: 'unreachable' };

export type OriginResult = 'public' | 'not_public' | 'not_found';

export interface DomainChecks {
  /** Fetches `https://{domain}{DOMAIN_CHECK_PATH}` and expects the renderer's answer for `expectedHost`. */
  probe(domain: string, expectedHost: string): Promise<ProbeResult>;
  /** Every address of the client's own server must be public (D2). */
  checkOrigin(host: string): Promise<OriginResult>;
}

export function createDomainChecks(options: {
  fetcher: SafeFetcher;
  resolver?: Resolver;
}): DomainChecks {
  const resolver = options.resolver ?? systemResolver;
  return {
    async probe(domain, expectedHost) {
      try {
        const page = await options.fetcher.fetch(`https://${domain}${DOMAIN_CHECK_PATH}`, {
          accept: 'text/plain',
        });
        if (page.url.protocol !== 'https:' || page.url.hostname !== domain) {
          return { kind: 'wrong_answer' };
        }
        return page.body.toString('utf8').trim() === domainCheckBody(expectedHost)
          ? { kind: 'reached' }
          : { kind: 'wrong_answer' };
      } catch (error) {
        if (error instanceof SafeFetchError) {
          return error.reason === 'http_error' || error.reason === 'too_many_redirects'
            ? { kind: 'wrong_answer' }
            : { kind: 'unreachable' };
        }
        throw error;
      }
    },

    async checkOrigin(host) {
      let addresses: { address: string }[];
      try {
        addresses = await resolver(host);
      } catch {
        return 'not_found';
      }
      if (addresses.length === 0) return 'not_found';
      return addresses.every((a) => isPublicAddress(a.address)) ? 'public' : 'not_public';
    },
  };
}

/**
 * Our host a rewrite rule (mode 3) sends `/blog` and `/offers` to: one per customer domain, under the free addresses'
 * wildcard. `fwd--` can never be a site's slug (slugs have no two hyphens in a row), so it never meets a free address.
 */
export function rewriteHostFor(domain: string, platformDomain: string): string {
  const digest = createHash('sha256').update(domain).digest('hex').slice(0, 16);
  return `fwd--${digest}.${platformDomain}`;
}
