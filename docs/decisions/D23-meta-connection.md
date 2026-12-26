# D23: Meta connection: token type, Graph API version, connect contract

**Status:** Contract decided, 18 Dec 2026 (day 10, Developer A). **Token type and API version
locked 23 Dec 2026 (day 13)**: system-user token, Graph API v27.0 (sections below; docs re-checked
23 Dec). Live test with the real Meta app still to do (see "Day 13 results"). Originally recommended
here and locked on day 13 with the real Meta app (Week 2 plan: "lock D11 and D12
before writing code"). This record is the Week 2 plan's "D11" (Graph API version) and "D12" (token
type); the repo had already used those numbers. Implements V1 plan 3.1 steps 1–5 and 9.7, CLAUDE.md
rules 4, 9, 12, D13. Contract: `packages/contracts/src/shared/connections.ts`.

Sources checked on 18 Dec 2026 (Meta's developer docs): Facebook Login for Business, the manual
login flow, access tokens and long-lived tokens, `debug_token`, permissions request/revoke,
securing requests (`appsecret_proof`), the data-deletion callback, the ad account reference and the
Graph API changelog.

## Plan D12: token type → system-user access token (locked day 13)

Facebook Login for Business configurations issue either a **user access token** or a
**business integration system-user access token** (BISU). Meta recommends the system-user token for
"programmatic, automated actions on your business clients' assets without having to rely on input
from an app user" (automated insights, conversions, server-to-server). It is issued only through the
authorization-code flow, is tied to the client's business portfolio (`client_business_id`) and
"defaults to never expire". User tokens are short-lived (hours) or long-lived (about 60 days) and
depend on the person.

So: one Login for Business configuration with the **system-user token, no expiry**, asking for the
permissions in `META_PERMISSIONS` (V1 plan 3.1). Still handled: `expires_at` /
`data_access_expires_at` from `debug_token` if set (→ `accessExpiresAt`, `expiring`, `token_expired`),
removal by the client (→ `access_removed`), invalidation (→ `token_invalid`).

Consequence: the client needs a Meta business portfolio (V1 plan 3.1 says "recommended"; with this
token type Meta requires it, and the client can create one in Meta's window).

## Plan D11: Graph API version → v27.0 (locked day 13)

Newest stable on 18 Dec 2026: **v27.0** (released 4 Nov 2026; v26.0 29 Jul 2026). Pinned as one
platform config value read by `packages/connectors/meta` (default `v27.0` in code), used for the
login address and every call. Upgraded on purpose in its own pull request, never automatically.

## Contract (decided)

- **Routes** (header of `connections.ts`): `GET …/connections/meta` (any member), `POST …/start`,
  `POST …/complete`, `DELETE …/connections/meta`, `PUT …/assets/selection` (all `...CONNECTED_ACCOUNT_CHANGE`:
  Owner + sign-in within 10 minutes), `GET …/assets` (any member), `POST …/assets/refresh`
  (`business.settings`), public `GET /api/v1/connections/meta/data-deletion/{code}`.
- **Complete also needs a recent sign-in** (rule 12 holds for the route that actually stores the
  token; no exception). The checks run before the state is read, so the web app's
  re-verify-and-retry reuses the same code and state.
- **State**: 32 random bytes (base64url, 43 characters), only SHA-256 stored, 10 minutes, single
  use, tied to business and user; a new start replaces the business's earlier unused state. Every
  state failure is one answer: 409 `connect_state_invalid`.
- **Callback page**: one fixed web path per deployment, `/connections/meta/callback`, listed in the
  Meta app's valid OAuth redirect URIs. The business ID stays in the URL of `complete` (D5); the web
  app remembers it across the redirect.
- **Statuses**: `not_connected`, `active`, `expiring`, `needs_reconnect`, `disconnected`. Not
  connected is a status, never a 404. `disconnected` (not the vault's `revoked`): the connection's
  state, separate from the token's.
- **Reconnect reasons**: `missing_permissions` (with the list), `token_expired`, `token_invalid`,
  `access_removed`. A connection with missing permissions is saved (200) as `needs_reconnect`.
- **No Meta names in fields**: our names (`accessExpiresAt`, `accountStatus`, `hasPaymentMethod`,
  `externalId`). Permission names are Meta's, because they are the permissions' identity.
- **Business portfolio** belongs to the connection (one per system-user token), not to the asset list.
- **Assets** from our copy with `syncedAt`, never live from Meta on a GET. One resource, not
  paginated. Kinds: ad account, Page, Instagram account, Pixel. Blocking `problems` versus
  selectable `warnings` (no payment method is a warning: the payment check is at publish, V1 3.1).
- **Ad account status mapping** (Meta `account_status`): 1 → `active`; 2 → `disabled`;
  3, 8, 9 → `payment_issue`; 7 → `under_review`; 100 → `closing`; 101 → `closed`; else `unknown`.
- **Selection** is Marketing OS's own choice within what was shared: at most 1 ad account, 1 Pixel,
  10 Pages, 10 Instagram accounts (`META_ASSET_SELECTION_LIMITS`, data). Owner + recent sign-in,
  because it decides which account spends money.
- **Disconnect**: deletes the token from the vault (crypto-shredding, D13), clears assets and
  selection, logs it; 200 with the `disconnected` connection. Nothing is deleted on Facebook and
  running campaigns keep running there.
- **Errors**: 409 with `META_CONFLICT_REASONS`; 503 with `META_UNAVAILABLE_REASONS`
  (`meta_not_configured`, `meta_unavailable`, `meta_rate_limited` + `Retry-After`); no new error code.
  Meta's error text never reaches the client.
- **Every call** to Meta sends `appsecret_proof` (HMAC-SHA256 of the token with the app secret), with
  "Require App Secret" on in the Meta app.

## Open points for day 13

1. **Listing what the client shared** with a system-user token: the docs give `client_business_id`
   but no single "selected assets" endpoint. Test `/me/adaccounts`, `/me/accounts`, the portfolio's
   client/owned assets and `debug_token` `granular_scopes` (`target_ids`) against the real app.
2. **Code exchange**: the Login for Business page omits `redirect_uri` on `/oauth/access_token`; the
   manual-flow page requires it. Send it; confirm in testing. Code lifetime is not documented: our
   10-minute state is the limit we control.
3. **Page tokens** (`meta_page` vault kind): whether lead webhooks and Page posts need Page tokens
   with a system-user token, or the system-user token suffices.
4. ~~**Instagram permission**~~ **Closed 19 Dec 2026 (Raja):** `instagram_basic` is added to
   `META_PERMISSIONS` (read-only: the linked Instagram accounts and their usernames). Not
   `instagram_manage_insights`; Instagram publishing permissions come later with the Social module.
5. **Deauthorise callback**: Meta's page for it was unavailable on 18 Dec; the data-deletion callback
   (`signed_request`, HMAC-SHA256 with the app secret, answer `{ url, confirmation_code }`) is
   documented. Confirm the deauthorise payload on day 13.
6. **Expiry options** of a system-user configuration (never vs 60 days) are chosen in the Meta app;
   keep "never" unless App Review asks otherwise.
7. **Tables** (day 13, `a-meta.prisma`): `connected_accounts`, `connected_assets`,
   `meta_connect_states`, `meta_data_deletions`, with delete rules chosen per table (D11) and
   composite keys (D12).
8. ~~**Permission wording** and the text before connecting~~ **Closed 19 Dec 2026 (Raja):** the text
   before connecting is `META_CONNECT_INTRO` and the data-deletion page text is
   `META_DATA_DELETION_TEXT` (contract data, `connections.ts`; the web app renders both and owns the
   per-permission labels). The support address on the deletion page is not decided: it is the
   platform setting `support.email` (`SUPPORT_EMAIL_SETTING`), sent as `supportEmail` (null until
   set) by the public status route on day 13, never hard-coded.

## Day 13 results (23 Dec 2026)

Built: `packages/connectors/meta` (pinned version, `appsecret_proof` on every call, 10 s timeouts,
back-off from `X-App-Usage` / `X-Business-Use-Case-Usage` / `X-Ad-Account-Usage`, paging to the end,
error mapping to `token_expired`, `rate_limited`, `permission_missing`, `account_disabled`,
`unavailable`, `unknown`; recorded-response tests only, no live calls in CI), the connect routes, the
assets with the ad account checks, the defaults route, Meta's callbacks and the daily token check.
Answers to the open points, as built (each to be confirmed in the live test):

1. **Listing what the client shared:** Meta documents no read edge for "ad accounts shared with this
   system user" (`/me/adaccounts` is not documented for it). We use `debug_token` `granular_scopes`
   `target_ids` (ads_management / ads_read → ad accounts; page scopes → Pages, else `/me/accounts`;
   instagram_basic and the Pages' linked accounts → Instagram), the ad accounts' `adspixels` →
   Pixels, and the portfolio from `/me?fields=client_business_id`. **Confirm live.**
2. **Code exchange:** `redirect_uri` is sent. Confirm live.
3. **Page tokens:** not needed on day 13 (no Page writes yet); the `meta_page` vault kind stays
   unused until the leads webhook (week 3).
4. **Deauthorise:** treated as the same `signed_request` as the data-deletion callback (verified the
   same way); it revokes the token and leaves the connection `needs_reconnect` (`access_removed`).
   **Confirm the payload live.**

- **Ad account money:** `spend_cap` and `amount_spent` are read as the account currency's basic unit
  (Meta's ad account reference); stored in minor units (rule 16). Confirm `amount_spent` live.
- **Matching callbacks to connections:** each connection keeps Meta's IDs for it (`/me` id and
  `debug_token` `user_id`, never returned). Finding the affected connections is a read across
  businesses, done only by the narrow `@marketing-os/db/meta-callbacks` store (apps/api and
  apps/worker only, ESLint + guard test; **approved as an exception to the "one cross-business read"
  rule**, recorded in CLAUDE.md rule 8 and D14 on 26 Dec 2026), which reads `(business_id, id)` and nothing else; each
  business is then worked by its own job in its own context. `meta_data_deletions` is a global table
  (docs/global-tables.md) holding Meta's user ID only as a SHA-256 hash.
- **Daily token check:** one hidden scheduled task per connected business (`scheduled_tasks.hidden`,
  not listed in Module 6); `expiring` 7 days before access ends; Owners are notified on a change.
  The daily re-check of ad accounts (day 15) is a TODO in that job.
- **Support address:** platform setting `support.email`, seeded `mccarthylabs.sg@gmail.com`
  (proposed, **pending Raja**; change it with a migration).

## Not chosen

- **User access token** (long-lived, 60 days): needs the person to come back every two months and
  breaks when they leave the business; Meta recommends the system-user token for this use.
- **Business ID in the callback path**: Meta needs each redirect address listed exactly.
- **A user route for complete that finds the business from the state**: every business route keeps
  the business in its URL (D5) and is covered by the route registry and the isolation suite.
- **Live asset list from Meta on every GET**: slow, rate-limited, and fails when Meta is down.
