/**
 * Connect with Facebook and the connected Meta assets (Week 2 plan day 13; V1 plan 3.1 steps 1–5,
 * 9.7; D13, D23). Requested by Developer B (meta-connect-and-assets.md). Contract only: the routes,
 * tables and the Meta connector are built on day 13. Field names are ours, not Meta's (D23).
 *
 * GET    /api/v1/businesses/{businessId}/connections/meta                  → metaConnectionSchema (any member)
 * POST   /api/v1/businesses/{businessId}/connections/meta/start   startMetaConnectionRequestSchema → startMetaConnectionResponseSchema (Owner + recent sign-in)
 * POST   /api/v1/businesses/{businessId}/connections/meta/complete completeMetaConnectionRequestSchema → metaConnectionSchema (Owner + recent sign-in)
 * DELETE /api/v1/businesses/{businessId}/connections/meta                  → metaConnectionSchema, status `disconnected` (Owner + recent sign-in)
 * GET    /api/v1/businesses/{businessId}/connections/meta/assets           → connectedAssetsSchema (any member)
 * PUT    /api/v1/businesses/{businessId}/connections/meta/assets/selection  updateAssetSelectionRequestSchema → connectedAssetsSchema (Owner + recent sign-in)
 * POST   /api/v1/businesses/{businessId}/connections/meta/assets/refresh   → 202 refreshConnectedAssetsResponseSchema (Owner, Admin: business.settings)
 * GET    /api/v1/businesses/{businessId}/connections/meta/defaults         → metaDefaultsSchema (any member)            [day 13, for day 15]
 * PUT    /api/v1/businesses/{businessId}/connections/meta/defaults  updateMetaDefaultsRequestSchema → metaDefaultsSchema (Owner, Admin: business.settings) [day 13]
 * GET    /api/v1/connections/meta/data-deletion/{confirmationCode}         → metaDataDeletionStatusSchema (public, no sign-in)
 * POST   /api/v1/connections/meta/deauthorize      (Meta's server only: form field signed_request) → 200 {}
 * POST   /api/v1/connections/meta/data-deletion    (Meta's server only: form field signed_request) → 200 { url, confirmation_code }
 * Day 16 (lead-forms.ts): POST / DELETE …/connections/meta/pages/{assetId}/lead-webhook, and Meta's
 * lead webhook GET / POST /api/v1/webhooks/meta (public, signed by Meta).
 *
 * "Owner + recent sign-in" = `...CONNECTED_ACCOUNT_CHANGE` (CLAUDE.md rule 12): 403 `role_not_allowed`
 * for other roles, 403 `reauth_required` without a sign-in in the last 10 minutes. These checks run
 * before the body is read, so a re-verify-and-retry (useReverifiedAction) never uses up a state.
 *
 * Connect flow
 * 1. `start` makes a one-time state (32 random bytes, only its SHA-256 stored, 10 minutes, tied to
 *    this business and user; a new start replaces the business's earlier unused state) and returns
 *    Meta's login address. The web app sends the browser there in the same tab
 *    (`window.location.assign`). Reconnect is the same route.
 * 2. Meta sends the browser back to the web app's fixed callback page `/connections/meta/callback`
 *    (no business ID in the path; Meta needs exact addresses, one per deployment). The web app keeps
 *    the business ID itself (e.g. sessionStorage before step 1) and POSTs `{ code, state }` to
 *    `complete`. A cancel (`error=access_denied`) is not sent to the API; the state just expires.
 * 3. The API checks the state (unused, unexpired, this user and business; one answer for all
 *    failures), exchanges the code with Meta on the server, checks the granted permissions, stores
 *    the token in the vault only (D13), records the business portfolio and syncs the assets.
 *    200 with the connection: `active`, or `needs_reconnect` + `missingPermissions`.
 *
 * Statuses (CONNECTION_STATUSES): not connected is a status, never a 404 (a 404 means the business).
 * Disconnect deletes the token from the vault, clears the asset list and selection and logs it.
 * Nothing is deleted on Facebook: campaigns, Pages, forms and leads stay there, and running
 * campaigns keep running and spending until paused in Ads Manager. A second disconnect returns the
 * same `disconnected` connection.
 *
 * Assets come from our copy (`connected_assets`), never from Meta on a GET: `syncedAt` says when.
 * They are synced on complete, by the daily check, and by `refresh` (a job; poll
 * GET …/jobs/{jobId} or the list). Which assets Marketing OS uses is our own `selected` flag,
 * within META_ASSET_SELECTION_LIMITS, chosen among what the client shared in Facebook's window.
 *
 * Day 15: Refresh and the daily check are one code path. Rows are matched on Meta's IDs (the same
 * rows every time). An asset that becomes unusable is deselected; a default that can no longer be
 * used is cleared (activity `meta.defaults_changed`, Owners notified `meta.default_cleared`). An
 * ad account whose "can run ads" changes is logged (`meta.ad_account_status_changed`); when a
 * selected one can no longer run ads, Owners get one notification (`meta.ad_account_cannot_run`),
 * only on that change, never again each day. Page tokens are kept in the vault (never returned).
 *
 * Errors: 400 VALIDATION_ERROR (selection issue codes: ASSET_SELECTION_ISSUE_CODES), 401, 403 (above),
 * 404 (another business, rule 4), 409 CONFLICT with META_CONFLICT_REASONS, 429 RATE_LIMITED (our
 * limits on start, complete and refresh, by user and IP), 503 SERVICE_UNAVAILABLE with
 * META_UNAVAILABLE_REASONS (`Retry-After` when Meta says how long). Meta's own error text is never
 * passed through.
 */
import { z } from 'zod';
import { activityActorSchema } from './activity.js';
import { moneySchema } from './money.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });

// ---- Permissions -----------------------------------------------------------------------------------

/**
 * The permissions Marketing OS asks Meta for (V1 plan 3.1 step 3), as Meta names them: they are the
 * identity of each permission, so the web app keys its plain-words labels on them. The Login for
 * Business configuration in the Meta app must ask for exactly these (D23).
 */
export const META_PERMISSIONS = [
  'ads_management',
  'ads_read',
  'business_management',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_ads',
  'pages_manage_metadata',
  'leads_retrieval',
  /**
   * Read-only: the Instagram accounts linked to the Pages and their usernames (approved by Raja,
   * 19 Dec 2026; D23). Not `instagram_manage_insights`; publishing permissions come with the Social
   * module.
   */
  'instagram_basic',
] as const;
export const metaPermissionSchema = z.enum(META_PERMISSIONS);
export type MetaPermission = z.infer<typeof metaPermissionSchema>;

// ---- Approved wording (Raja, 19 Dec 2026) ----------------------------------------------------------

/**
 * The text shown before the Owner connects (the web app renders it; data, so a wording change needs
 * no code). `canDo` is a bulleted list, in this order.
 */
export const META_CONNECT_INTRO = Object.freeze({
  title: 'Connect your Facebook business account',
  canDoHeading: 'Marketing OS will be able to:',
  canDo: Object.freeze([
    'Create and manage your Facebook and Instagram ads',
    'See your ad results and spend',
    'Receive leads from your Meta lead forms',
    'Read your Facebook Pages and linked Instagram accounts',
  ]),
  footnote:
    'We never see your Facebook password, and you can disconnect at any time from Settings. Ad spend is billed to your own ad account by Meta.',
} as const);

/** Plain words for each status on the data-deletion page. */
export const META_DATA_DELETION_STATUS_LABELS = Object.freeze({
  received: 'received',
  in_progress: 'in progress',
  completed: 'completed',
} as const);

/**
 * The data-deletion status page (`/meta/data-deletion?code=…`). Replace `{code}`, `{status}` (from
 * META_DATA_DELETION_STATUS_LABELS) and `{supportEmail}` (the status response's `supportEmail`, a
 * platform setting: the address is not decided yet, so it is never hard-coded). Use
 * `contactLineWithoutEmail` instead of `contactLine` while `supportEmail` is null.
 */
export const META_DATA_DELETION_TEXT = Object.freeze({
  body: 'Your data deletion request has been received. We are deleting the Facebook and Instagram data Marketing OS received through your connection (access tokens, account and Page details, ad data and lead data from Meta). This normally completes within 30 days.',
  statusLine: 'Request code: {code} · Status: {status}',
  contactLine: 'Questions? Contact {supportEmail}.',
  contactLineWithoutEmail: 'Questions? Contact us.',
} as const);

/** Platform setting (global, `platform_settings`) holding the support address shown above. */
export const SUPPORT_EMAIL_SETTING = 'support.email';

// ---- Connection ------------------------------------------------------------------------------------

export const CONNECTION_STATUSES = [
  /** Never connected (all other fields null or empty). */
  'not_connected',
  /** Connected and working. */
  'active',
  /** Working, but access ends within the warning window (platform setting, default 7 days). */
  'expiring',
  /** Saved but not usable until the Owner connects again; `reconnectReason` says why. */
  'needs_reconnect',
  /** Disconnected in Marketing OS; `disconnectedAt` / `disconnectedBy` say when and by whom. */
  'disconnected',
] as const;
export const connectionStatusSchema = z.enum(CONNECTION_STATUSES);
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

export const RECONNECT_REASONS = [
  /** Not every permission in META_PERMISSIONS was granted; see `missingPermissions`. */
  'missing_permissions',
  /** Access ended at `accessExpiresAt`. */
  'token_expired',
  /** Meta no longer accepts the access (e.g. password change, security check). */
  'token_invalid',
  /**
   * The client removed Marketing OS on Facebook (business integrations or app settings), or Meta
   * told us so through its deauthorise callback.
   */
  'access_removed',
] as const;
export const reconnectReasonSchema = z.enum(RECONNECT_REASONS);
export type ReconnectReason = z.infer<typeof reconnectReasonSchema>;

/** Meta's numeric ID of an asset or business portfolio, as a string (not a secret). */
export const metaExternalIdSchema = z.string().regex(/^\d{1,32}$/);

export const metaPortfolioSchema = z.strictObject({
  externalId: metaExternalIdSchema,
  name: z.string(),
});

/**
 * The business's Meta connection and its token health (the daily check). Never contains a token,
 * token type, Meta user ID or the granted-scopes string.
 */
export const metaConnectionSchema = z.strictObject({
  provider: z.literal('meta'),
  status: connectionStatusSchema,
  /** Set only while `needs_reconnect`. */
  reconnectReason: reconnectReasonSchema.nullable(),
  /** Empty unless `reconnectReason` is `missing_permissions`. */
  missingPermissions: z.array(metaPermissionSchema),
  /** The Meta business portfolio this connection belongs to (one per connection). */
  portfolio: metaPortfolioSchema.nullable(),
  /** The member who connected it (last complete). */
  connectedBy: activityActorSchema.nullable(),
  connectedAt: isoDate.nullable(),
  /** When access ends, if it ends by date; null for access that does not expire by time. */
  accessExpiresAt: isoDate.nullable(),
  /** When the daily token check last ran. */
  lastCheckedAt: isoDate.nullable(),
  disconnectedAt: isoDate.nullable(),
  /** A member, or the system (Meta's deauthorise or data-deletion callback). */
  disconnectedBy: activityActorSchema.nullable(),
});
export type MetaConnection = z.infer<typeof metaConnectionSchema>;

// ---- Start and complete ----------------------------------------------------------------------------

/** No body is needed; an empty object is accepted. */
export const startMetaConnectionRequestSchema = z.strictObject({});

export const startMetaConnectionResponseSchema = z.strictObject({
  /** Meta's login address (Facebook Login for Business). Send the browser there in the same tab. */
  url: z.url({ protocol: /^https$/, hostname: /(^|\.)facebook\.com$/ }),
  /** When the state in `url` stops working (10 minutes). */
  expiresAt: isoDate,
});
export type StartMetaConnectionResponse = z.infer<typeof startMetaConnectionResponseSchema>;

/** 43 base64url characters = 32 random bytes. */
export const CONNECT_STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const completeMetaConnectionRequestSchema = z.strictObject({
  /** Meta's one-time authorisation code from the callback address; opaque to us. */
  code: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[\x21-\x7E]+$/),
  state: z.string().regex(CONNECT_STATE_PATTERN, { error: 'Invalid state' }),
});
export type CompleteMetaConnectionRequest = z.infer<typeof completeMetaConnectionRequestSchema>;

// ---- Assets ----------------------------------------------------------------------------------------

/** The business portfolio is not an asset: it is the connection's `portfolio`. */
export const CONNECTED_ASSET_KINDS = ['ad_account', 'page', 'instagram_account', 'pixel'] as const;
export const connectedAssetKindSchema = z.enum(CONNECTED_ASSET_KINDS);
export type ConnectedAssetKind = z.infer<typeof connectedAssetKindSchema>;

/**
 * How many of each kind Marketing OS uses at once (D23): one ad account and one Pixel for campaigns,
 * several Pages and Instagram accounts (lead webhooks, posts). Data, so it can change without code.
 */
export const META_ASSET_SELECTION_LIMITS: Readonly<Record<ConnectedAssetKind, number>> =
  Object.freeze({ ad_account: 1, page: 10, instagram_account: 10, pixel: 1 });

/** Our reading of Meta's ad account status (D23 maps Meta's numeric codes to these). */
export const AD_ACCOUNT_STATUSES = [
  'active',
  'disabled',
  /** Unpaid balance, pending settlement or grace period. */
  'payment_issue',
  'under_review',
  'closing',
  'closed',
  /** A code we do not know yet. */
  'unknown',
] as const;
export const adAccountStatusSchema = z.enum(AD_ACCOUNT_STATUSES);
export type AdAccountStatus = z.infer<typeof adAccountStatusSchema>;

/** Why an asset cannot be selected (`usable: false`). */
export const ASSET_PROBLEMS = [
  'account_disabled',
  'account_payment_issue',
  'account_under_review',
  'account_closed',
  /** Marketing OS was not given enough control of this asset (e.g. not allowed to run ads for the Page). */
  'insufficient_access',
  /** A permission this kind needs was not granted (the connection is `needs_reconnect`). */
  'permission_missing',
] as const;
export const assetProblemSchema = z.enum(ASSET_PROBLEMS);

/** Shown on the asset, which can still be selected. */
export const ASSET_WARNINGS = [
  /** Ads cannot be published until the client adds one on Facebook (V1 plan 3.1, payment check). */
  'no_payment_method',
  /** We could not see the payment method (needs full control of the ad account). */
  'payment_method_unknown',
  /** No event for META_PIXEL_QUIET_DAYS days (or never): set by the sync, so screens agree. */
  'pixel_not_receiving_events',
  /** Added day 13: the ad account's currency is not the business's (shown, never blocking). */
  'currency_mismatch',
  /** Added day 13: the ad account's time zone is not the business's (shown, never blocking). */
  'timezone_mismatch',
] as const;

/** A Pixel with no event for this many days gets `pixel_not_receiving_events` (day 13; data). */
export const META_PIXEL_QUIET_DAYS = 7;

/**
 * Why ads cannot run on an ad account (day 13 for day 15; Dev B's meta-ad-account-checks.md).
 * Mapped from Meta's `account_status` (Marketing API ad account reference, read 23 Dec 2026):
 * 2 DISABLED → `disabled`; 3 UNSETTLED and 8 PENDING_SETTLEMENT → `unsettled_payment`;
 * 9 IN_GRACE_PERIOD → `in_grace_period`; 7 PENDING_RISK_REVIEW → `pending_review`;
 * 100 PENDING_CLOSURE → `pending_closure`; 101 CLOSED → `closed`; any other code → `other`.
 * An ACTIVE (1) account still cannot run ads with no payment method (`no_payment_method`) or when
 * `amountSpent` has reached `spendCap` (`spend_cap_reached`).
 */
export const AD_ACCOUNT_CANNOT_RUN_REASONS = [
  'disabled',
  'unsettled_payment',
  'in_grace_period',
  'pending_review',
  'pending_closure',
  'closed',
  'no_payment_method',
  'spend_cap_reached',
  'other',
] as const;
export const adAccountCannotRunReasonSchema = z.enum(AD_ACCOUNT_CANNOT_RUN_REASONS);
export type AdAccountCannotRunReason = z.infer<typeof adAccountCannotRunReasonSchema>;

/**
 * Meta's `disable_reason` (why a disabled account was disabled), as our names: the codes 1–15 of
 * the ad account reference, lower-cased. 0 NONE is null; an unknown code is `other`.
 */
export const META_DISABLE_REASONS = [
  'ads_integrity_policy',
  'ads_ip_review',
  'risk_payment',
  'gray_account_shut_down',
  'ads_afc_review',
  'business_integrity_rar',
  'permanent_close',
  'unused_reseller_account',
  'unused_account',
  'umbrella_ad_account',
  'business_manager_integrity_policy',
  'misrepresented_ad_account',
  'aoab_deshare_legal_entity',
  'ctx_thread_review',
  'compromised_ad_account',
  'other',
] as const;
export const metaDisableReasonSchema = z.enum(META_DISABLE_REASONS);
export type MetaDisableReason = z.infer<typeof metaDisableReasonSchema>;
export const assetWarningSchema = z.enum(ASSET_WARNINGS);

const assetBase = {
  /** Our ID: use it in the selection. */
  id: uuid,
  /** Meta's ID (an ad account without the `act_` prefix). Search on it, show it small. */
  externalId: metaExternalIdSchema,
  name: z.string(),
  /** Marketing OS uses it (the picker's saved choice). */
  selected: z.boolean(),
  /** False when `problems` is not empty. */
  usable: z.boolean(),
  problems: z.array(assetProblemSchema),
  warnings: z.array(assetWarningSchema),
};

export const adAccountAssetSchema = z.strictObject({
  ...assetBase,
  kind: z.literal('ad_account'),
  accountStatus: adAccountStatusSchema,
  /** ISO 4217 code of the account (Meta bills in it). */
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** IANA time zone of the account, when Meta gives one. */
  timezone: z.string().nullable(),
  /** Null when we could not see it (warning `payment_method_unknown`). */
  hasPaymentMethod: z.boolean().nullable(),
  /** Pixels shared with this ad account. */
  pixelExternalIds: z.array(metaExternalIdSchema),
  // ---- Day 13, for day 15's checks (Dev B's meta-ad-account-checks.md). Optional for now so the
  // web app's mocks keep parsing; the API always sends them (made required in a later PR). ----
  /** Meta's spend cap in the account's currency, minor units; null when there is none (Meta's 0). */
  spendCap: moneySchema.nullable().optional(),
  /** Spent against the spend cap (or in total without one), minor units; null when Meta did not say. */
  amountSpent: moneySchema.nullable().optional(),
  /**
   * Pages this ad account can run ads for: Meta's `promote_pages` edge ("all pages that have been
   * promoted under the ad account"), limited to Pages shared with Marketing OS. A list, not one.
   */
  linkedPageExternalIds: z.array(metaExternalIdSchema).optional(),
  /** False when `cannotRunReason` is set. Our own check; Meta is never called on a GET. */
  canRunAds: z.boolean().optional(),
  cannotRunReason: adAccountCannotRunReasonSchema.nullable().optional(),
  /** Why Meta disabled it (`disable_reason`), when it did. */
  disableReason: metaDisableReasonSchema.nullable().optional(),
  /** Plain words for the reason (ours, from Meta's documented codes; never Meta's free text). */
  metaReasonText: z.string().nullable().optional(),
  /** What the client should do next, in plain words; null when ads can run. */
  nextStep: z.string().nullable().optional(),
  /** When this account was last checked with Meta (after connect, Refresh, or the daily job). */
  lastCheckedAt: isoDate.nullable().optional(),
});

/**
 * Day 15: whether Marketing OS receives this Page's leads by webhook. Day 16: POST / DELETE
 * …/connections/meta/pages/{assetId}/lead-webhook (lead-forms.ts) subscribes and unsubscribes.
 */
export const LEAD_WEBHOOK_STATUSES = ['not_subscribed', 'subscribed', 'failed'] as const;
export const leadWebhookStatusSchema = z.enum(LEAD_WEBHOOK_STATUSES);

/** Day 16: why the subscription failed (`leadWebhookStatus: 'failed'`), in our words. */
export const LEAD_WEBHOOK_FAILURES = [
  /** No Page token in the vault (the system user has no task on the Page): Refresh the assets. */
  'page_token_missing',
  /** Meta refused for a missing permission or Page role (pages_manage_metadata, leads_retrieval). */
  'permission_missing',
  /** Meta refused for another reason; try again later. */
  'meta_error',
] as const;
export const leadWebhookFailureSchema = z.enum(LEAD_WEBHOOK_FAILURES);

export const pageAssetSchema = z.strictObject({
  ...assetBase,
  kind: z.literal('page'),
  /** The Instagram account linked to this Page, if any. */
  instagramAccountExternalId: metaExternalIdSchema.nullable(),
  /**
   * Day 15 placeholder (optional for now; the API always sends it): `not_subscribed` until day 16
   * subscribes the selected Pages to the lead webhook.
   */
  leadWebhookStatus: leadWebhookStatusSchema.optional(),
  /** Day 16 (optional; the API always sends it): set while `leadWebhookStatus` is `failed`. */
  leadWebhookFailure: leadWebhookFailureSchema.nullable().optional(),
});

export const instagramAccountAssetSchema = z.strictObject({
  ...assetBase,
  kind: z.literal('instagram_account'),
  /** Without the @. */
  username: z.string().nullable(),
  /** The Page it is linked to, if any. */
  pageExternalId: metaExternalIdSchema.nullable(),
});

export const pixelAssetSchema = z.strictObject({
  ...assetBase,
  kind: z.literal('pixel'),
  /** When Meta last received an event from it; null when never or unknown. */
  lastEventAt: isoDate.nullable(),
  adAccountExternalIds: z.array(metaExternalIdSchema),
});

export const connectedAssetSchema = z.discriminatedUnion('kind', [
  adAccountAssetSchema,
  pageAssetSchema,
  instagramAccountAssetSchema,
  pixelAssetSchema,
]);
export type ConnectedAsset = z.infer<typeof connectedAssetSchema>;

/**
 * Everything the client shared, as one resource (not paginated: a business has a few dozen at most;
 * the picker searches and filters in the browser). Ordered by kind (CONNECTED_ASSET_KINDS), then name.
 * Empty, with `syncedAt: null`, when not connected or disconnected.
 */
export const connectedAssetsSchema = z.strictObject({
  syncedAt: isoDate.nullable(),
  /** A sync job is running; poll until false (or the job). */
  syncing: z.boolean(),
  assets: z.array(connectedAssetSchema),
});
export type ConnectedAssets = z.infer<typeof connectedAssetsSchema>;

/**
 * The full new selection (our asset IDs); an empty list selects nothing. Replaces the old one.
 * Allowed while the connection is `active` or `expiring` (else 409 `connection_not_active`).
 */
export const updateAssetSelectionRequestSchema = z.strictObject({
  assetIds: z
    .array(uuid)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'Repeated asset ID' }),
});
export type UpdateAssetSelectionRequest = z.infer<typeof updateAssetSelectionRequestSchema>;

/**
 * `details.issues[].code` on a 400 for the selection; `path` is `assetIds.N` for one asset, or
 * `assetIds` for `too_many_selected` (with the kind in the message).
 */
export const ASSET_SELECTION_ISSUE_CODES = [
  /** Not one of this business's connected assets (or gone since the last sync). */
  'unknown_asset',
  /** The asset has `problems`. */
  'asset_not_usable',
  /** More than META_ASSET_SELECTION_LIMITS allows for one kind. */
  'too_many_selected',
] as const;

export const refreshConnectedAssetsResponseSchema = z.strictObject({
  /** Poll GET …/jobs/{jobId}. A refresh already running returns its job. */
  jobId: uuid,
});

// ---- Defaults (day 13, for day 15) -----------------------------------------------------------------

/**
 * The business's default ad account and default Facebook Page (our asset IDs), used when a campaign
 * does not choose one. At most one of each per business. A separate resource, not a flag on assets.
 *
 * PUT replaces both (null clears one). Each must be a `selected`, usable asset of the right kind in
 * the business's `active` or `expiring` connection (else 400 with DEFAULTS_ISSUE_CODES, or 409
 * `connection_not_active`). Owner or Admin (`business.settings`); no recent sign-in needed because
 * choosing among already-selected assets changes no connected account (the selection does, Owner +
 * recent sign-in). Logged (`meta.defaults_changed`). Disconnecting, a reconnect that drops the
 * asset, or deselecting it clears the default.
 */
export const metaDefaultsSchema = z.strictObject({
  adAccountId: uuid.nullable(),
  pageId: uuid.nullable(),
});
export type MetaDefaults = z.infer<typeof metaDefaultsSchema>;

export const updateMetaDefaultsRequestSchema = metaDefaultsSchema;
export type UpdateMetaDefaultsRequest = z.infer<typeof updateMetaDefaultsRequestSchema>;

/** `details.issues[].code` on a 400 for the defaults; `path` is `adAccountId` or `pageId`. */
export const DEFAULTS_ISSUE_CODES = [
  /** Not one of this business's connected assets. */
  'unknown_asset',
  /** An asset of another kind (e.g. a Pixel as the default Page). */
  'wrong_kind',
  /** Not in the selection: select it first (Owner + recent sign-in). */
  'not_selected',
  /** The asset has `problems`. */
  'asset_not_usable',
] as const;

// ---- Errors ----------------------------------------------------------------------------------------

export const META_CONFLICT_REASONS = [
  /** The state is unknown, used, expired, or not this user's or business's: start again. */
  'connect_state_invalid',
  /** Meta refused the code (expired or used): start again. */
  'meta_code_rejected',
  /** The action needs an `active` or `expiring` connection. */
  'connection_not_active',
  /** From week 3 on any route that calls Meta: the token stopped working; the connection is now `needs_reconnect`. */
  'meta_reconnect_required',
  /** Meta refused a call for a permission that is not granted; `details.missingPermissions`. */
  'meta_permission_missing',
] as const;
export const metaConflictReasonSchema = z.enum(META_CONFLICT_REASONS);

export const metaPermissionMissingDetailsSchema = z.strictObject({
  reason: z.literal('meta_permission_missing'),
  missingPermissions: z.array(metaPermissionSchema).min(1),
});

export const META_UNAVAILABLE_REASONS = [
  /** This deployment has no Meta app settings yet (no app ID or configuration). */
  'meta_not_configured',
  /** Meta did not answer or answered with a server error: try again shortly (D9). */
  'meta_unavailable',
  /** Meta asked us to slow down; `Retry-After` when Meta says how long. */
  'meta_rate_limited',
] as const;
export const metaUnavailableReasonSchema = z.enum(META_UNAVAILABLE_REASONS);

// ---- Meta's data-deletion status page --------------------------------------------------------------

/** The code we return to Meta's data-deletion callback: 16 random bytes, base64url. */
export const DATA_DELETION_CODE_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * Shown on the public status page Meta links to (`<web app>/meta/data-deletion?code=…`). Only the
 * status and dates: never a business, user or asset.
 */
export const metaDataDeletionStatusSchema = z.strictObject({
  status: z.enum(['received', 'in_progress', 'completed']),
  receivedAt: isoDate,
  completedAt: isoDate.nullable(),
  /**
   * The support address for META_DATA_DELETION_TEXT (platform setting SUPPORT_EMAIL_SETTING); null
   * until it is set. Optional for now (added 19 Dec); the API always sends it once the route exists.
   */
  supportEmail: z.email().nullable().optional(),
});
export type MetaDataDeletionStatus = z.infer<typeof metaDataDeletionStatusSchema>;
