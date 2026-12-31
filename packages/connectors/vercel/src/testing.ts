/**
 * In-memory stand-ins for tests (never in production): a Vercel project with its domains, and domain checks whose answers
 * a test sets. Each fake counts what it was asked.
 */
import { ConflictError, ServiceUnavailableError } from '@marketing-os/core';
import { VERCEL_DOMAIN_TAKEN_MESSAGE, type ProjectDomain, type VercelDomains } from './client.js';
import type { DomainChecks, OriginResult, ProbeResult } from './checks.js';

/** The registrable part, good enough for test names: the last two labels. */
const apexOf = (name: string) => name.split('.').slice(-2).join('.');

export interface FakeVercel extends VercelDomains {
  /** Domains on the project. */
  readonly domains: Map<string, ProjectDomain>;
  /** Names Vercel refuses (another project has them). */
  readonly taken: Set<string>;
  /** Names whose ownership must be shown with a TXT record first. */
  readonly needsTxt: Set<string>;
  /** Names whose DNS points to us. */
  readonly configured: Set<string>;
  /** Every call fails with 503 while true. */
  down: boolean;
  readonly calls: string[];
}

export function createFakeVercel(): FakeVercel {
  const domains = new Map<string, ProjectDomain>();
  const taken = new Set<string>();
  const needsTxt = new Set<string>();
  const configured = new Set<string>();
  const calls: string[] = [];
  const fake: FakeVercel = {
    domains,
    taken,
    needsTxt,
    configured,
    down: false,
    calls,
    addDomain(name, options = {}) {
      calls.push(
        options.redirectTo === undefined ? `add ${name}` : `add ${name} -> ${options.redirectTo}`,
      );
      if (fake.down) return Promise.reject(new ServiceUnavailableError());
      if (taken.has(name)) {
        return Promise.reject(
          new ConflictError(VERCEL_DOMAIN_TAKEN_MESSAGE, { details: { reason: 'domain_taken' } }),
        );
      }
      const existing = domains.get(name);
      if (existing !== undefined) return Promise.resolve(existing);
      const apexName = apexOf(name);
      const domain: ProjectDomain = {
        name,
        apexName,
        verified: !needsTxt.has(name),
        verification: needsTxt.has(name)
          ? [
              {
                type: 'TXT',
                domain: `_vercel.${apexName}`,
                value: `vc-domain-verify=${name},abc123`,
              },
            ]
          : [],
      };
      domains.set(name, domain);
      return Promise.resolve(domain);
    },
    getDomain(name) {
      calls.push(`get ${name}`);
      if (fake.down) return Promise.reject(new ServiceUnavailableError());
      return Promise.resolve(domains.get(name) ?? null);
    },
    verifyDomain(name) {
      calls.push(`verify ${name}`);
      if (fake.down) return Promise.reject(new ServiceUnavailableError());
      const domain = domains.get(name);
      if (domain === undefined)
        return Promise.resolve({ verified: false, code: 'domain_does_not_exist' });
      if (needsTxt.has(name))
        return Promise.resolve({ verified: false, code: 'missing_txt_record' });
      domains.set(name, { ...domain, verified: true, verification: [] });
      return Promise.resolve({ verified: true });
    },
    getConfig(name) {
      calls.push(`config ${name}`);
      if (fake.down) return Promise.reject(new ServiceUnavailableError());
      return Promise.resolve({
        misconfigured: !configured.has(name),
        ipv4: '76.76.21.21',
        cname: 'cname.vercel-dns.com.',
      });
    },
    removeDomain(name) {
      calls.push(`remove ${name}`);
      if (fake.down) return Promise.reject(new ServiceUnavailableError());
      domains.delete(name);
      return Promise.resolve();
    },
  };
  return fake;
}

export interface FakeDomainChecks extends DomainChecks {
  /** `{domain}` → what its check page answers; unset: unreachable. */
  readonly probes: Map<string, ProbeResult>;
  /** Origin host → result; unset: public. */
  readonly origins: Map<string, OriginResult>;
  readonly calls: string[];
}

export function createFakeDomainChecks(): FakeDomainChecks {
  const probes = new Map<string, ProbeResult>();
  const origins = new Map<string, OriginResult>();
  const calls: string[] = [];
  return {
    probes,
    origins,
    calls,
    probe(domain, expectedHost) {
      calls.push(`probe ${domain} ${expectedHost}`);
      return Promise.resolve(probes.get(domain) ?? { kind: 'unreachable' });
    },
    checkOrigin(host) {
      calls.push(`origin ${host}`);
      return Promise.resolve(origins.get(host) ?? 'public');
    },
  };
}
