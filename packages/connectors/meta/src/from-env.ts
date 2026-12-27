/**
 * The Meta client of a deployment, from its platform config (CLAUDE.md rule 6: our own Meta app's
 * ID, secret and Login for Business configuration are platform config, in the environment). Null when
 * the deployment has no Meta app yet; throws MetaConfigError (naming variables, never values) when it
 * is half set.
 */
import { createMetaClient, type MetaClient, type MetaClientOptions } from './client.js';
import { loadMetaConfig, MetaConfigError } from './config.js';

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

/** The verify token of Meta's webhook handshake (day 16): letters, digits and `._~-`, 16–128. */
const VERIFY_TOKEN = /^[A-Za-z0-9._~-]{16,128}$/;

/**
 * META_WEBHOOK_VERIFY_TOKEN (day 16): the string we type into the App Dashboard's webhook settings,
 * echoed by Meta in the GET handshake. Platform config, never logged. Null when not set (the webhook
 * then answers 503 meta_not_configured); a malformed value throws MetaConfigError (name only).
 */
export function readMetaWebhookVerifyToken(env: NodeJS.ProcessEnv): string | null {
  const value = (env['META_WEBHOOK_VERIFY_TOKEN'] ?? '').trim();
  if (value === '') return null;
  if (!VERIFY_TOKEN.test(value)) {
    throw new MetaConfigError(
      'META_WEBHOOK_VERIFY_TOKEN is invalid: use 16 to 128 letters, digits or . _ ~ -',
    );
  }
  return value;
}
