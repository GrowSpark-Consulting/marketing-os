/**
 * The deployment's Vercel connection, from platform config (CLAUDE.md rule 6): `VERCEL_API_TOKEN` (a token that can manage
 * the `sites` project's domains), `VERCEL_SITES_PROJECT_ID` and, for a team, `VERCEL_TEAM_ID`. Null when the token or the
 * project is missing: the domain routes then answer 503. The token is never logged.
 */
import { createVercelDomains, type VercelConfig, type VercelDomains } from './client.js';

export function vercelConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): VercelConfig | null {
  const value = (name: string) => {
    const raw = env[name]?.trim();
    return raw === undefined || raw === '' ? null : raw;
  };
  const token = value('VERCEL_API_TOKEN');
  const projectId = value('VERCEL_SITES_PROJECT_ID');
  if (token === null || projectId === null) return null;
  return { token, projectId, teamId: value('VERCEL_TEAM_ID') };
}

export function createVercelDomainsFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): VercelDomains | null {
  const config = vercelConfigFromEnv(env);
  return config === null ? null : createVercelDomains(config);
}
