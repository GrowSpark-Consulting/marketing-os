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
  APP_LIMIT_KEY,
  appsecretProof,
  BLOCK_WITHOUT_HINT_MS,
  createMetaClient,
  limitKeyOf,
  MAX_PAGES,
  SLOW_DOWN_PERCENT,
  slowDownMsFor,
  UPLOAD_IDLE_MS,
  UPLOAD_TIMEOUT_MS,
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
export { readUsage, type MetaUsage, type UsageLevel } from './usage.js';
export {
  connectRedisMetaLimiter,
  createMemoryMetaLimiter,
  createRedisMetaLimiter,
  type AcquireResult,
  type GateUpdate,
  type LimiterRedis,
  type MetaRateLimiter,
  type RedisMetaLimiterOptions,
} from './limiter.js';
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
export { createMetaClientFromEnv, readMetaWebhookVerifyToken } from './from-env.js';
export {
  createLeadForm,
  isTicked,
  LEAD_FIELDS,
  leadCreatedAt,
  leadFormNodeSchema,
  leadNodeSchema,
  META_SIGNATURE_HEADER,
  META_STANDARD_QUESTION_TYPES,
  parseLeadgenWebhook,
  readFormLeads,
  readLead,
  readPageLeadForms,
  signWebhookForTest,
  subscribePageToLeads,
  unsubscribePageFromApp,
  verifyWebhookSignature,
  type LeadFormNode,
  type LeadgenChange,
  type LeadNode,
  type MetaFormQuestion,
  type MetaFormSpec,
} from './leads.js';
export { imageHashSchema, uploadAdImage } from './ad-images.js';
export {
  streamUpload,
  type UploadRequest,
  type UploadResponse,
  type UploadTransport,
} from './upload.js';
export {
  explainVideoError,
  finishVideoUpload,
  isMetaUploadUrl,
  readVideoStatus,
  readVideoThumbnails,
  sendVideoFile,
  startVideoUpload,
  videoUploadMayWork,
  type VideoStatus,
  type VideoThumbnail,
  type VideoUpload,
} from './videos.js';
export { CALL_TO_ACTION_CODES, callToActionsFor } from './call-to-action.js';
export {
  GOAL_MAPPING,
  type GoalDestination,
  type MetaGoalSettings,
  SPECIAL_AD_CATEGORY_CODES,
} from './goals.js';
export {
  createPausedObject,
  deleteObject,
  findByReference,
  metaTime,
  readObjectStatus,
  readSavedAudienceTargeting,
  setAdSetStart,
  setObjectBudget,
  setObjectStatus,
  type AdObjectEdge,
  type AdObjectParent,
  type ObjectStatus,
} from './publish.js';
export {
  leadsOf,
  minorFromDecimal,
  readInsights,
  readLiveCampaign,
  readLiveCampaigns,
  type InsightsLevel,
  type InsightsRow,
  type LiveAd,
  type LiveAdSet,
  type LiveCampaign,
  type LiveCampaigns,
} from './insights.js';
export { explainPublishError, type PublishErrorText } from './publish-errors.js';
export {
  readInterests,
  readLocations,
  readMinimumBudget,
  readReachEstimate,
  readSavedAudiences,
  searchInterests,
  searchLocations,
  TARGETING_SEARCH_LIMIT,
  targetingSpecOf,
  type LocationType,
  type MetaInterest,
  type MetaLocation,
  type MetaSavedAudience,
  type MinimumBudget,
  type ReachEstimate,
  type TargetingInput,
} from './targeting.js';
