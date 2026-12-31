/**
 * One check of a domain (Week 4 plan day 26): what Vercel says about it, whether its check page answers through HTTPS, and
 * for mode 2 whether the client's own server is public. Used by the API's `check` route and the worker's repeating check,
 * so both say the same. Writes nothing; the caller stores the result.
 *
 * - Modes 1, 2 and the fallback: the domain is on our `sites` Vercel project. `verified` once Vercel accepts it (a TXT
 *   record first when another Vercel account has it) and its DNS points to Vercel; `ssl` issued once the check page answers
 *   over HTTPS for the domain.
 * - Mode 3: not on Vercel. Verified and `ssl` issued once the check page answers through the client's rewrite rule, for
 *   our host of that domain.
 * - Mode 2 with a server that is not a public address: `verification` failed (D2).
 */
import type { DnsRecord, DomainMode } from '@marketing-os/contracts';
import { ServiceUnavailableError } from '@marketing-os/core';
import type { DomainConfig, ProjectDomain, VercelDomains } from './client.js';
import { rewriteHostFor, type DomainChecks, type OriginResult } from './checks.js';

export interface DomainToCheck {
  domain: string;
  mode: DomainMode;
  originHost: string | null;
}

export interface DomainState {
  verification: 'pending' | 'verified' | 'failed';
  ssl: 'pending' | 'issued' | 'failed';
  dnsRecords: DnsRecord[];
  /** Mode 2 only; null otherwise. */
  origin: OriginResult | null;
}

export interface DomainStateDependencies {
  /** Null when the deployment has no Vercel token: modes 1, 2 and the fallback cannot be checked (503). */
  vercel: VercelDomains | null;
  checks: DomainChecks;
  platformDomain: string;
}

/** Whether a mode is served through our Vercel project (everything but a rewrite rule). */
export const onVercel = (mode: DomainMode) => mode !== 'folder_rewrite';

/** The `www.` name added next to a mode 1 apex domain, redirected to it by Vercel. */
export const wwwOf = (domain: { name: string; apexName: string }) =>
  domain.name === domain.apexName ? `www.${domain.name}` : null;

/** `@` for the apex, else the labels before it: `www`, `blog`, `_vercel`. */
export function recordName(host: string, apexName: string): string {
  if (host === apexName) return '@';
  return host.endsWith(`.${apexName}`) ? host.slice(0, -(apexName.length + 1)) : host;
}

function hostRecord(host: string, apexName: string, config: DomainConfig): DnsRecord | null {
  const status = config.misconfigured ? 'missing' : 'ok';
  if (host === apexName) {
    return config.ipv4 === null ? null : { type: 'A', name: '@', value: config.ipv4, status };
  }
  return config.cname === null
    ? null
    : { type: 'CNAME', name: recordName(host, apexName), value: config.cname, status };
}

function txtRecords(domain: ProjectDomain): DnsRecord[] {
  if (domain.verified) return [];
  return domain.verification
    .filter((challenge) => challenge.type === 'TXT')
    .map((challenge) => ({
      type: 'TXT' as const,
      name: recordName(challenge.domain, domain.apexName),
      value: challenge.value,
      status: 'missing' as const,
    }));
}

export async function checkDomainState(
  deps: DomainStateDependencies,
  target: DomainToCheck,
): Promise<DomainState> {
  if (!onVercel(target.mode)) {
    const ourHost = rewriteHostFor(target.domain, deps.platformDomain);
    const probe = await deps.checks.probe(target.domain, ourHost);
    const reached = probe.kind === 'reached';
    return {
      verification: reached ? 'verified' : 'pending',
      ssl: reached ? 'issued' : 'pending',
      dnsRecords: [],
      origin: null,
    };
  }

  if (deps.vercel === null) throw vercelMissing();
  const vercel = deps.vercel;
  let domain = (await vercel.getDomain(target.domain)) ?? (await vercel.addDomain(target.domain));
  if (!domain.verified) {
    const result = await vercel.verifyDomain(target.domain);
    if (result.verified) domain = { ...domain, verified: true, verification: [] };
  }
  const config = await vercel.getConfig(target.domain);
  const records: DnsRecord[] = [];
  const own = hostRecord(target.domain, domain.apexName, config);
  if (own !== null) records.push(own);
  const www = target.mode === 'full_site' ? wwwOf(domain) : null;
  if (www !== null) {
    if ((await vercel.getDomain(www)) === null) {
      await vercel.addDomain(www, { redirectTo: target.domain });
    }
    const wwwRecord = hostRecord(www, domain.apexName, await vercel.getConfig(www));
    if (wwwRecord !== null) records.push(wwwRecord);
  }
  records.push(...txtRecords(domain));

  const origin =
    target.mode === 'folder_proxy' && target.originHost !== null
      ? await deps.checks.checkOrigin(target.originHost)
      : null;
  const dnsReady = domain.verified && !config.misconfigured;
  const verification =
    origin === 'not_public'
      ? 'failed'
      : dnsReady && origin !== 'not_found'
        ? 'verified'
        : 'pending';
  const ssl =
    verification === 'verified' &&
    (await deps.checks.probe(target.domain, target.domain)).kind === 'reached'
      ? 'issued'
      : 'pending';
  return { verification, ssl, dnsRecords: records, origin };
}

/** 503 when the deployment has no Vercel token yet (`VERCEL_API_TOKEN`, `VERCEL_SITES_PROJECT_ID`). */
export function vercelMissing(): ServiceUnavailableError {
  return new ServiceUnavailableError('Domains cannot be connected yet. Try again later.');
}
