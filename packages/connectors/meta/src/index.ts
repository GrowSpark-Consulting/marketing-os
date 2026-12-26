/**
 * @marketing-os/connector-meta: the one Meta connector (V1 plan 9.3; Week 2 plan day 13; D23).
 * Every Graph API call of Marketing OS goes through here. It holds no state about businesses and
 * never touches the database or the vault: callers pass the token they read from the vault.
 */
export {
  buildLoginUrl,
  loadMetaConfig,
  META_CALLBACK_PATH,
  META_DIALOG_ORIGIN,
  META_GRAPH_API_VERSION,
  META_GRAPH_ORIGIN,
  MetaConfigError,
  type MetaAppConfig,
} from './config.js';
export {
  appsecretProof,
  createMetaClient,
  MAX_PAGES,
  SLOW_DOWN_PERCENT,
  type FetchLike,
  type GraphParams,
  type MetaClient,
  type MetaClientOptions,
} from './client.js';
export {
  classifyMetaError,
  META_ERROR_KINDS,
  MetaApiError,
  type MetaErrorInfo,
  type MetaErrorKind,
  type MetaTokenProblem,
} from './errors.js';
export { readUsage, type MetaUsage } from './usage.js';
export {
  AD_ACCOUNT_FIELDS,
  debugToken,
  exchangeCode,
  grantedPermissions,
  readAdAccount,
  readAdAccountPixels,
  readBusiness,
  readInstagramAccount,
  readMe,
  readMyPages,
  readPage,
  readPageToken,
  readPromotePages,
  type AdAccountNode,
  type ExchangedToken,
  type PageNode,
  type PixelNode,
  type TokenFacts,
} from './graph.js';
export {
  adAccountStatusOf,
  CANNOT_RUN_TEXT,
  checkAdAccount,
  DISABLE_REASON_TEXT,
  disableReasonOf,
  type AdAccountCheck,
} from './ad-account.js';
export { syncAssets, type AssetSnapshot, type SyncedAsset } from './assets.js';
export {
  MAX_SIGNED_REQUEST_LENGTH,
  parseSignedRequest,
  signRequestForTest,
  type SignedRequest,
} from './signed-request.js';
export { createMetaClientFromEnv } from './from-env.js';
