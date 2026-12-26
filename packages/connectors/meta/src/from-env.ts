/**
 * The Meta client of a deployment, from its platform config (CLAUDE.md rule 6: our own Meta app's
 * ID, secret and Login for Business configuration are platform config, in the environment). Null when
 * the deployment has no Meta app yet; throws MetaConfigError (naming variables, never values) when it
 * is half set.
 */
import { createMetaClient, type MetaClient, type MetaClientOptions } from './client.js';
import { loadMetaConfig } from './config.js';

/**
 * `options` (day 15): the per-ad-account limiter shared by every process (Redis) and the business of
 * the current call, from the server's context.
 */
export function createMetaClientFromEnv(
  env: NodeJS.ProcessEnv,
  webAppUrl: string,
  options: Pick<MetaClientOptions, 'limiter' | 'businessKey'> = {},
): MetaClient | null {
  const config = loadMetaConfig(env, webAppUrl);
  return config === null
    ? null
    : createMetaClient({ config, fetch: globalThis.fetch.bind(globalThis), ...options });
}
