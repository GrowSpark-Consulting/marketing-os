/**
 * The Graph API calls Marketing OS makes, with Meta's field names checked in Meta's docs on
 * 23 Dec 2026 (Graph API v27.0). Each response is parsed with Zod; anything we did not ask for is
 * dropped. Our own names (contracts) are mapped in assets.ts.
 *
 * Sources: Facebook Login for Business and the manual login flow (code exchange, `/me` with
 * `client_business_id`, `/me/permissions`), `debug_token`, the ad account reference (fields,
 * `adspixels`, `promote_pages`), the Page node (`instagram_business_account`,
 * `connected_instagram_account`), the User `accounts` edge, the IG User node (`username`) and the
 * Business node.
 */
import { z } from 'zod';
import type { MetaClient } from './client.js';

const idString = z.union([z.string(), z.number().int()]).transform(String);
const numericString = z.union([z.string().regex(/^-?\d+$/), z.number().int()]).transform(String);

// ---- Code exchange and token facts ------------------------------------------------------------------

const exchangeSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().int().nonnegative().optional(),
});

export interface ExchangedToken {
  /** Kept only in memory until it is stored in the vault. */
  accessToken: string;
  /** Seconds, when Meta gives one (system-user tokens default to never expiring). */
  expiresIn: number | null;
}

/**
 * Exchanges the login code for a token: `GET /oauth/access_token` with client_id, client_secret,
 * redirect_uri (the manual flow requires the same redirect_uri as the login; the Login for Business
 * example omits it, so we send it, D23) and code.
 */
export async function exchangeCode(client: MetaClient, code: string): Promise<ExchangedToken> {
  const body = exchangeSchema.parse(
    await client.getWithoutToken('oauth/access_token', {
      client_id: client.config.appId,
      client_secret: client.config.appSecret,
      redirect_uri: client.config.redirectUri,
      code,
    }),
  );
  return { accessToken: body.access_token, expiresIn: body.expires_in ?? null };
}

const meSchema = z.object({ id: idString, client_business_id: idString.optional() });

/** `GET /me?fields=id,client_business_id`: the system user and the client's business portfolio. */
export async function readMe(
  client: MetaClient,
  token: string,
): Promise<{ id: string; clientBusinessId: string | null }> {
  const me = meSchema.parse(await client.get(token, 'me', { fields: 'id,client_business_id' }));
  return { id: me.id, clientBusinessId: me.client_business_id ?? null };
}

const permissionsSchema = z.array(z.object({ permission: z.string(), status: z.string() }).loose());

/** `GET /me/permissions`: `{ permission, status: granted | declined | expired }`. Granted ones only. */
export async function grantedPermissions(client: MetaClient, token: string): Promise<string[]> {
  const rows = permissionsSchema.parse(await client.getAll(token, 'me/permissions'));
  return rows.filter((row) => row.status === 'granted').map((row) => row.permission);
}

const debugSchema = z.object({
  data: z
    .object({
      app_id: idString.optional(),
      is_valid: z.boolean().optional(),
      expires_at: z.number().int().optional(),
      data_access_expires_at: z.number().int().optional(),
      scopes: z.array(z.string()).optional(),
      granular_scopes: z
        .array(
          z.object({
            scope: z.string(),
            target_ids: z.array(idString).nullable().optional(),
          }),
        )
        .optional(),
      user_id: idString.optional(),
      error: z
        .object({ code: z.number().int().optional(), subcode: z.number().int().optional() })
        .loose()
        .optional(),
    })
    .loose(),
});

export interface TokenFacts {
  isValid: boolean;
  /** Our app's token? (debug_token `app_id`). */
  appId: string | null;
  /** null: no expiry by time (Meta's 0 or missing). */
  expiresAt: Date | null;
  dataAccessExpiresAt: Date | null;
  scopes: string[];
  /** Per permission, the asset IDs it is limited to; absent when it applies to everything. */
  targets: ReadonlyMap<string, readonly string[]>;
  userId: string | null;
  errorSubcode: number | null;
}

function fromUnix(seconds: number | undefined): Date | null {
  return seconds === undefined || seconds <= 0 ? null : new Date(seconds * 1000);
}

/** `GET /debug_token?input_token=…` with the app access token (server-side only). */
export async function debugToken(client: MetaClient, inputToken: string): Promise<TokenFacts> {
  const { data } = debugSchema.parse(
    await client.getAsApp('debug_token', { input_token: inputToken }),
  );
  const targets = new Map<string, readonly string[]>();
  for (const scope of data.granular_scopes ?? []) {
    if (scope.target_ids) targets.set(scope.scope, scope.target_ids);
  }
  return {
    isValid: data.is_valid === true,
    appId: data.app_id ?? null,
    expiresAt: fromUnix(data.expires_at),
    dataAccessExpiresAt: fromUnix(data.data_access_expires_at),
    scopes: data.scopes ?? [],
    targets,
    userId: data.user_id ?? null,
    errorSubcode: data.error?.subcode ?? null,
  };
}

// ---- Business portfolio -----------------------------------------------------------------------------

const nodeNameSchema = z.object({ id: idString, name: z.string().optional() });

export async function readBusiness(
  client: MetaClient,
  token: string,
  businessId: string,
): Promise<{ id: string; name: string }> {
  const node = nodeNameSchema.parse(await client.get(token, businessId, { fields: 'id,name' }));
  return { id: node.id, name: node.name ?? node.id };
}

// ---- Ad accounts ------------------------------------------------------------------------------------

/** The ad account fields we read (ad account reference). */
export const AD_ACCOUNT_FIELDS = [
  'id',
  'account_id',
  'name',
  'account_status',
  'disable_reason',
  'currency',
  'timezone_name',
  'spend_cap',
  'amount_spent',
  'funding_source',
  'user_tasks',
] as const;

export const adAccountNodeSchema = z.object({
  id: z.string(),
  account_id: numericString,
  name: z.string().optional(),
  account_status: z.number().int(),
  disable_reason: z.number().int().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  timezone_name: z.string().optional(),
  /** Numeric string, the currency's basic unit (e.g. cents); "0" means no spend cap. */
  spend_cap: numericString.optional(),
  amount_spent: numericString.optional(),
  /** ID of the payment method; Meta omits it without a payment method or without MANAGE access. */
  funding_source: numericString.optional(),
  user_tasks: z.array(z.string()).optional(),
});
export type AdAccountNode = z.infer<typeof adAccountNodeSchema>;

/** `GET /act_{id}?fields=…`. `adAccountId` without the `act_` prefix. */
export async function readAdAccount(
  client: MetaClient,
  token: string,
  adAccountId: string,
): Promise<AdAccountNode> {
  return adAccountNodeSchema.parse(
    await client.get(token, `act_${adAccountId}`, { fields: AD_ACCOUNT_FIELDS.join(',') }),
  );
}

export const pixelNodeSchema = z.object({
  id: idString,
  name: z.string().optional(),
  /** "Time at which the pixel was last fired" (datetime). */
  last_fired_time: z.string().optional(),
  is_unavailable: z.boolean().optional(),
});
export type PixelNode = z.infer<typeof pixelNodeSchema>;

/** `GET /act_{id}/adspixels`: the Pixels of an ad account. */
export async function readAdAccountPixels(
  client: MetaClient,
  token: string,
  adAccountId: string,
): Promise<PixelNode[]> {
  return z.array(pixelNodeSchema).parse(
    await client.getAll(token, `act_${adAccountId}/adspixels`, {
      fields: 'id,name,last_fired_time,is_unavailable',
    }),
  );
}

/** `GET /act_{id}/promote_pages`: Pages promoted under the ad account (needs pages_manage_ads). */
export async function readPromotePages(
  client: MetaClient,
  token: string,
  adAccountId: string,
): Promise<string[]> {
  const rows = z
    .array(nodeNameSchema)
    .parse(await client.getAll(token, `act_${adAccountId}/promote_pages`, { fields: 'id' }));
  return rows.map((row) => row.id);
}

// ---- Pages and Instagram accounts -------------------------------------------------------------------

const igRefSchema = z.object({ id: idString }).loose();

export const pageNodeSchema = z.object({
  id: idString,
  name: z.string().optional(),
  instagram_business_account: igRefSchema.optional(),
  connected_instagram_account: igRefSchema.optional(),
});
export type PageNode = z.infer<typeof pageNodeSchema>;

const PAGE_FIELDS = 'id,name,instagram_business_account,connected_instagram_account';

/** `GET /{page-id}?fields=…`. Never asks for the Page's access_token (readPageToken does, day 15). */
export async function readPage(
  client: MetaClient,
  token: string,
  pageId: string,
): Promise<PageNode> {
  return pageNodeSchema.parse(await client.get(token, pageId, { fields: PAGE_FIELDS }));
}

const pageTokenSchema = z.object({ id: idString, access_token: z.string().min(1).optional() });

/**
 * `GET /{page-id}?fields=access_token` (day 15): the Page access token for this Page, derived from
 * the system-user token ("Get a Page access token" in the Pages API docs). Null when Meta gives
 * none (the system user has no task on the Page). The value goes straight into the vault (kind
 * `meta_page`, D13): never logged, kept or returned.
 */
export async function readPageToken(
  client: MetaClient,
  token: string,
  pageId: string,
): Promise<string | null> {
  const node = pageTokenSchema.parse(await client.get(token, pageId, { fields: 'access_token' }));
  return node.access_token ?? null;
}

/** `GET /me/accounts`: Pages the token has a role on (used when the token is not limited to Pages). */
export async function readMyPages(client: MetaClient, token: string): Promise<PageNode[]> {
  return z
    .array(pageNodeSchema)
    .parse(await client.getAll(token, 'me/accounts', { fields: PAGE_FIELDS }));
}

const igNodeSchema = z.object({
  id: idString,
  username: z.string().optional(),
  name: z.string().optional(),
});

/** `GET /{ig-user-id}?fields=id,username,name`. */
export async function readInstagramAccount(
  client: MetaClient,
  token: string,
  igUserId: string,
): Promise<{ id: string; username: string | null; name: string | null }> {
  const node = igNodeSchema.parse(
    await client.get(token, igUserId, { fields: 'id,username,name' }),
  );
  return { id: node.id, username: node.username ?? null, name: node.name ?? null };
}
