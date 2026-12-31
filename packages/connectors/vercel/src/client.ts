/**
 * Vercel's domain API for the `sites` project (Week 4 plan day 26; D23 of that plan). Read 31 Dec 2026 from Vercel's REST
 * API reference and "Configuring Custom Domains" (multi-tenant platforms):
 *
 *   POST   /v10/projects/{project}/domains               add a domain; `verified` and a TXT `verification` challenge
 *   GET    /v9/projects/{project}/domains/{domain}       the same, later
 *   POST   /v9/projects/{project}/domains/{domain}/verify  check the TXT challenge again (400 with a code: not yet)
 *   GET    /v6/domains/{domain}/config                   `misconfigured`, and the A / CNAME values to show (rank 1)
 *   DELETE /v9/projects/{project}/domains/{domain}       remove it
 *
 * The token is platform config (CLAUDE.md rule 6), sent only in the Authorization header, never logged and never in an
 * error. Vercel's own error text never leaves this file either: only our words and the HTTP status.
 */
import { ConflictError, InternalError, ServiceUnavailableError } from '@marketing-os/core';
import { z } from 'zod';

export interface VercelConfig {
  token: string;
  /** The `sites` project's ID or name. */
  projectId: string;
  /** Our Vercel team; null for a personal account. */
  teamId: string | null;
}

/** A TXT record Vercel asks for when the domain is already on another Vercel account. */
export interface VerificationChallenge {
  type: string;
  /** Full host, e.g. `_vercel.abc.com`. */
  domain: string;
  value: string;
}

export interface ProjectDomain {
  name: string;
  /** The registrable domain: `abc.com` for `www.abc.com`, `abc.co.in` for `shop.abc.co.in`. */
  apexName: string;
  verified: boolean;
  verification: VerificationChallenge[];
}

export interface DomainConfig {
  /** False: DNS points to Vercel and a certificate can be issued. */
  misconfigured: boolean;
  /** The A record value for an apex domain (rank 1). */
  ipv4: string | null;
  /** The CNAME value for a subdomain (rank 1), as Vercel gives it (ends with a dot). */
  cname: string | null;
}

export type VerifyResult = { verified: true } | { verified: false; code: string };

export interface VercelDomains {
  /**
   * Adds the domain to the project; a domain the project already has is read back instead. `redirectTo`: Vercel answers
   * every request on it with a permanent redirect to that domain (`www.abc.com` to `abc.com`).
   */
  addDomain(name: string, options?: { redirectTo?: string }): Promise<ProjectDomain>;
  getDomain(name: string): Promise<ProjectDomain | null>;
  verifyDomain(name: string): Promise<VerifyResult>;
  getConfig(name: string): Promise<DomainConfig>;
  /** Removes it from the project. Nothing to remove: fine (safe to repeat). */
  removeDomain(name: string): Promise<void>;
}

/** 409 `domain_taken`: Vercel has the address on another project or will not allow it. Never says whose. */
export const VERCEL_DOMAIN_TAKEN_MESSAGE =
  'This web address is already used somewhere else, so it cannot be connected here.';

const API = 'https://api.vercel.com';
const TIMEOUT_MS = 10_000;

const projectDomainSchema = z.object({
  name: z.string(),
  apexName: z.string(),
  verified: z.boolean(),
  verification: z
    .array(z.object({ type: z.string(), domain: z.string(), value: z.string() }))
    .optional(),
});

const configSchema = z.object({
  misconfigured: z.boolean(),
  recommendedIPv4: z.array(z.object({ rank: z.number(), value: z.array(z.string()) })).default([]),
  recommendedCNAME: z.array(z.object({ rank: z.number(), value: z.string() })).default([]),
});

const errorCodeSchema = z.object({ error: z.object({ code: z.string() }).optional() });

function toDomain(value: unknown): ProjectDomain {
  const parsed = projectDomainSchema.safeParse(value);
  if (!parsed.success) throw new InternalError('Vercel answered in a way we do not understand.');
  const { name, apexName, verified, verification } = parsed.data;
  return { name, apexName, verified, verification: verification ?? [] };
}

function rankOne<T extends { rank: number }>(list: readonly T[]): T | undefined {
  return [...list].sort((a, b) => a.rank - b.rank)[0];
}

export function createVercelDomains(
  config: VercelConfig,
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
): VercelDomains {
  const project = encodeURIComponent(config.projectId);

  function url(path: string): string {
    const full = new URL(path, API);
    if (config.teamId !== null) full.searchParams.set('teamId', config.teamId);
    return full.toString();
  }

  async function call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    let response: Response;
    try {
      response = await fetchImpl(url(path), {
        method,
        headers: {
          Authorization: `Bearer ${config.token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      // A timeout or a network error. The request (with the token) is not kept in the cause.
      throw new ServiceUnavailableError(undefined, { cause: new Error(`Vercel ${method} failed`) });
    }
    const text = await response.text().catch(() => '');
    let json: unknown;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    if (response.status === 429 || response.status >= 500) {
      throw new ServiceUnavailableError(undefined, {
        cause: new Error(`Vercel answered ${String(response.status)}`),
      });
    }
    if (response.status === 401 || response.status === 402) {
      // Our token or our account: a platform problem, never the customer's.
      throw new InternalError(undefined, {
        cause: new Error(`Vercel answered ${String(response.status)}`),
      });
    }
    return { status: response.status, json };
  }

  const domainPath = (name: string) =>
    `/v9/projects/${project}/domains/${encodeURIComponent(name)}`;

  async function getDomain(name: string): Promise<ProjectDomain | null> {
    const { status, json } = await call('GET', domainPath(name));
    if (status === 404) return null;
    if (status !== 200) throw unexpected('GET domain', status);
    return toDomain(json);
  }

  return {
    async addDomain(name, options = {}) {
      const body =
        options.redirectTo === undefined
          ? { name }
          : { name, redirect: options.redirectTo, redirectStatusCode: 308 };
      const { status, json } = await call('POST', `/v10/projects/${project}/domains`, body);
      if (status === 200) return toDomain(json);
      if (status === 409 || status === 403) {
        // 409 also when this project already has it (a repeated request): read it back.
        const existing = await getDomain(name);
        if (existing !== null) return existing;
        throw new ConflictError(VERCEL_DOMAIN_TAKEN_MESSAGE, {
          details: { reason: 'domain_taken' },
        });
      }
      if (status === 400) {
        throw new ConflictError(VERCEL_DOMAIN_TAKEN_MESSAGE, {
          details: { reason: 'domain_taken' },
        });
      }
      throw unexpected('POST domain', status);
    },

    getDomain,

    async verifyDomain(name) {
      const { status, json } = await call('POST', `${domainPath(name)}/verify`);
      if (status === 200) {
        const domain = toDomain(json);
        return domain.verified ? { verified: true } : { verified: false, code: 'not_verified' };
      }
      if (status === 400 || status === 404) {
        const code = errorCodeSchema.safeParse(json).data?.error?.code ?? 'not_verified';
        return { verified: false, code: /^[a-z_]{1,60}$/.test(code) ? code : 'not_verified' };
      }
      throw unexpected('verify domain', status);
    },

    async getConfig(name) {
      const { status, json } = await call('GET', `/v6/domains/${encodeURIComponent(name)}/config`);
      if (status !== 200) throw unexpected('GET config', status);
      const parsed = configSchema.safeParse(json);
      if (!parsed.success)
        throw new InternalError('Vercel answered in a way we do not understand.');
      const ipv4 = rankOne(parsed.data.recommendedIPv4)?.value[0] ?? null;
      const cname = rankOne(parsed.data.recommendedCNAME)?.value ?? null;
      return { misconfigured: parsed.data.misconfigured, ipv4, cname };
    },

    async removeDomain(name) {
      const { status } = await call('DELETE', domainPath(name));
      if (status === 200 || status === 404) return;
      throw unexpected('DELETE domain', status);
    },
  };
}

function unexpected(what: string, status: number): Error {
  return new InternalError(undefined, { cause: new Error(`Vercel ${what}: ${String(status)}`) });
}
