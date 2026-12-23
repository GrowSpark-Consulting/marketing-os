/**
 * Meta app settings (D23). The app ID, app secret and Login for Business configuration ID are our
 * own platform app's settings (CLAUDE.md rule 6: platform config, environment only); they never
 * come from the browser. The Graph API version is pinned here and changed on purpose, in its own
 * pull request, never automatically.
 */
import { z } from 'zod';

/**
 * Newest stable Graph API version on 23 Dec 2026: v27.0, released 4 Nov 2026 (Meta's Graph API
 * changelog: "The latest Graph API version is: v27.0"). Recorded in D23.
 */
export const META_GRAPH_API_VERSION = 'v27.0';

/** Meta's hosts. The login dialog is on www.facebook.com, every API call on graph.facebook.com. */
export const META_DIALOG_ORIGIN = 'https://www.facebook.com';
export const META_GRAPH_ORIGIN = 'https://graph.facebook.com';

/** The web app's fixed callback page (D23), listed in the Meta app's valid OAuth redirect URIs. */
export const META_CALLBACK_PATH = '/connections/meta/callback';

export interface MetaAppConfig {
  appId: string;
  /** Never logged, never returned. Used for appsecret_proof, the code exchange and signed requests. */
  appSecret: string;
  /** Facebook Login for Business configuration (system-user token, D23). */
  loginConfigId: string;
  graphApiVersion: string;
  /** `${WEB_APP_URL}/connections/meta/callback`. */
  redirectUri: string;
}

const envSchema = z.object({
  META_APP_ID: z.string().regex(/^\d{1,32}$/),
  META_APP_SECRET: z.string().regex(/^[A-Za-z0-9]{16,128}$/),
  META_LOGIN_CONFIG_ID: z.string().regex(/^\d{1,32}$/),
  META_GRAPH_API_VERSION: z
    .string()
    .regex(/^v\d{1,3}\.\d$/)
    .optional(),
});

export class MetaConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MetaConfigError';
  }
}

/**
 * The Meta app settings, or null when this deployment has none yet (routes answer 503
 * `meta_not_configured`). Partly set or malformed values throw: a typo must not look like "off".
 * The error names the variables, never their values.
 */
export function loadMetaConfig(env: NodeJS.ProcessEnv, webAppUrl: string): MetaAppConfig | null {
  const names = ['META_APP_ID', 'META_APP_SECRET', 'META_LOGIN_CONFIG_ID'] as const;
  const present = names.filter((name) => (env[name] ?? '').trim() !== '');
  if (present.length === 0) return null;
  const parsed = envSchema.safeParse({
    META_APP_ID: env['META_APP_ID']?.trim(),
    META_APP_SECRET: env['META_APP_SECRET']?.trim(),
    META_LOGIN_CONFIG_ID: env['META_LOGIN_CONFIG_ID']?.trim(),
    META_GRAPH_API_VERSION: env['META_GRAPH_API_VERSION']?.trim() || undefined,
  });
  if (!parsed.success) {
    const bad = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    throw new MetaConfigError(
      `Meta app settings are incomplete or invalid: ${bad.join(', ')}. Set all of META_APP_ID, META_APP_SECRET and META_LOGIN_CONFIG_ID, or none.`,
    );
  }
  return {
    appId: parsed.data.META_APP_ID,
    appSecret: parsed.data.META_APP_SECRET,
    loginConfigId: parsed.data.META_LOGIN_CONFIG_ID,
    graphApiVersion: parsed.data.META_GRAPH_API_VERSION ?? META_GRAPH_API_VERSION,
    redirectUri: `${webAppUrl.replace(/\/+$/, '')}${META_CALLBACK_PATH}`,
  };
}

/**
 * Meta's Facebook Login for Business address (manual flow): client_id, redirect_uri, state and the
 * configuration ID (`config_id`, which replaces `scope` for system-user tokens), with
 * `response_type=code` because system-user tokens need the authorization-code grant.
 */
export function buildLoginUrl(config: MetaAppConfig, state: string): string {
  const url = new URL(`${META_DIALOG_ORIGIN}/${config.graphApiVersion}/dialog/oauth`);
  url.searchParams.set('client_id', config.appId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('config_id', config.loginConfigId);
  url.searchParams.set('response_type', 'code');
  return url.toString();
}
