# D23: Meta connection: token type, Graph API version, connect contract

**Status:** Contract decided, 18 Dec 2026 (day 10, Developer A). **Token type and API version
locked 23 Dec 2026 (day 13)**: system-user token, Graph API v27.0 (sections below; docs re-checked
23 Dec). Live test with the real Meta app still to do (see "Day 13 results"). **Day 15 (26 Dec 2026):** the
ad account and Page sync on Refresh and in the daily check, Page tokens in the vault, and the free
per-ad-account limiter (see "Day 15 results"). **Day 16 (26 Dec 2026):** instant forms, the Page lead
subscription, Meta's lead webhook, lead processing, the 15-minute safety net and the 30-day clean-up
of raw lead data (see "Day 16 results"). **Day 17 (27 Dec 2026):** the webhook's rate limit, the safety
net's rotation, returning leads and the default privacy policy link (see "Day 17 changes"). Originally recommended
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
   unused until the leads webhook (week 3). **Day 15: stored, see "Day 15 results".**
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
  The daily re-check of ad accounts (day 15) is a TODO in that job. **Day 15: built, see "Day 15
  results".**
- **Support address:** platform setting `support.email`, seeded `mccarthylabs.sg@gmail.com`
  (proposed, **pending Raja**; change it with a migration).

## Day 15 results (26 Dec 2026)

Week 3 plan day 15, built on recorded Meta responses only (the Meta app is not ready).

**Ad accounts and Pages live in `connected_assets`.** The Week 3 plan names `meta_ad_accounts` and
`meta_pages` tables. This record's day 13 contract already keeps every shared asset in
`connected_assets`, one row per business, kind and Meta ID (unique `(business_id, kind, external_id)`).
So day 15 adds no table; decisions override the plan. Per ad account the row keeps: status, currency,
timezone, payment method, spend cap and amount spent (minor units, rule 16), its Pixels (their own
rows, with last activity), linked Pages, `canRunAds`, `cannotRunReason`, `metaReasonText`, `nextStep`
and the last check (`lastCheckedAt`). Pages keep their linked Instagram account and
`leadWebhookStatus`. That status is `not_subscribed` until day 16 subscribes the lead webhook; once
stored, it is kept across syncs.

**One sync, two triggers.** Refresh (job `meta.assets_sync`) and the daily check (`meta.token_health`,
the hidden system task) run the same `syncAssetsNow`. Each sync:

- upserts on the unique key, so there are never duplicates;
- deselects an asset that can no longer be used;
- removes assets that are no longer shared;
- in the same transaction:
  - logs `meta.ad_account_status_changed` when an ad account's "can run ads" changes (from → to);
  - notifies Owners (`meta.ad_account_cannot_run`) when a selected ad account can no longer run ads.
    This happens only on a change, at most once a day per account and reason, never as a daily repeat;
  - clears a default that is no longer selected and usable (`meta.defaults_changed`, cause
    `no_longer_usable`) and notifies Owners (`meta.default_cleared`).

The daily job syncs only while the connection is `active` or `expiring`. It schedules the next check
before it syncs. A Meta outage during the sync fails that run (retried, then shown as `failed` in the
task registry), but the daily chain never stops.

**Page tokens (`meta_page`).** After each sync, the token of each usable shared Page
(`GET /{page-id}?fields=access_token`) goes into the vault: kind `meta_page`, external reference = the
Page's Meta ID.

- It is written only when new or changed. The comparison happens in memory; the value is never kept
  or logged.
- It is revoked when the Page is no longer shared, on disconnect, on Meta's deauthorise and on data
  deletion.
- A Page that Meta gives no token for is skipped.
- Changes are in the activity log (`secret.created`, `.replaced`, `.revoked`) but send no email alert.
  Page tokens follow the Facebook connection, whose changes already alert the Owners.
- No API ever returns a Page token, and none is ever logged (tested in
  `meta-sync.integration.test.ts`).

**One request line per ad account (the limiter, `packages/connectors/meta/src/limiter.ts`).** Meta's
Marketing API limits apply per ad account (business-use-case limits) and per app. BullMQ Pro "groups"
would give each ad account its own queue, but they are paid, so (cost rule) every Graph call goes
through a small free limiter instead:

- **Keys:**
  - `app`: Meta's app-wide limit (`X-App-Usage`). A gate shared by every business.
  - `{business}:act_{id}`: calls about one ad account. A gate and a lock: one call per ad account at a
    time, across the API and every worker.
  - `{business}:other`: the business's other calls. A gate.
- **A gate holds two times:**
  - `blocked`: Meta said the limit is reached. It lasts until the regain time in
    `X-Business-Use-Case-Usage` or `X-Ad-Account-Usage`, or `Retry-After`, else 60 s.
  - `next`: usage is above 80 %, so calls are spread out, up to 2 s apart at 100 %.
- **Which gate moves:** the business-use-case and ad-account headers move only the gate of that call's
  key, so one busy ad account waits alone. `X-App-Usage` and app-level error codes (4, 341) close the
  `app` gate.
- **Waiting:** a call that would wait longer than its budget (8 s) fails at once as `rate_limited`
  with `retryAfterSeconds`. The API answers 503 `meta_rate_limited` with Retry-After; BullMQ retries a
  job later. If a process dies mid-call, its lock expires on its own (call timeout + 5 s).
- **Shared state:** gates and locks are in Redis (`meta-limit:{key}` hash and `meta-limit:{key}:lock`,
  two atomic Lua scripts; keys expire an hour after their last change), shared by the API and every
  worker. If Redis cannot be reached, each process falls back to an in-memory limiter and logs it
  once, so our own outage never blocks Meta calls.
- **Tests:** recorded headers only (`limiter.test.ts`). `limiter.integration.test.ts` runs two
  limiters on the real Redis, standing in for two processes.

**Meta's callbacks for several deployments:** built on day 22, see "Forwarder" below. Each deployment's login redirect address
must still be listed in the Meta app.

**To check live once the Meta app exists** (in addition to the day 13 list):

1. `GET /{page-id}?fields=access_token` with the system-user token returns the Page token, and the
   token does not expire.
2. The real usage headers:
   - `X-Business-Use-Case-Usage`: is it keyed by the business or by the ad account?
     `estimated_time_to_regain_access` in minutes.
   - `X-Ad-Account-Usage`: `acc_id_util_pct`, and `reset_time_duration` in seconds.
   - `X-App-Usage`.
   - Which error codes come back at a limit (80000–80014, 17, 4, 613).
3. After a change on Meta's side (payment method removed, account disabled), the next daily check
   shows the new state.
4. With several ad accounts in one business, one ad account at its limit does not stop the others.

## Day 16 results (26 Dec 2026)

Week 3 plan day 16 (V1 plan 3.1 step 6; plan D18: raw lead data 30 days), built on recorded Meta
responses and a recorded webhook payload only (the Meta app is not ready). Contracts:
`packages/contracts/src/shared/lead-forms.ts` (forms, leads inbox), `events.ts` (`lead.received`),
`connections.ts` (`leadWebhookStatus`, `leadWebhookFailure`). Tables (`a-meta-leads.prisma`):
`lead_forms`, `meta_leads`, `meta_lead_payloads`, `webhook_events`; `connected_assets` gains
`lead_webhook_status`, `lead_webhook_failure`, `lead_webhook_changed_at`.

**Lead forms.** `POST …/lead-forms` creates the form on the Page through Meta
(`POST /{page-id}/leadgen_forms`, Page token from the vault) and records it. Standard questions (full
name, phone, email, city) map to contact fields; a custom question goes to the contact's timeline, or
to an active text custom field when one is chosen. A phone or an email question is required (no
contact without one). The privacy policy link is required in the request: the Business Brain has no
privacy-policy field yet. The form is shown only to people the ad targets
(`block_display_for_non_targeted_viewer`). Consent boxes are optional, one per channel (WhatsApp,
email), never required and never ticked by default, with the exact wording stored for the consent
proof. `POST …/lead-forms/refresh` reads the forms already on the Page (origin `meta`); those never
record consent, because their checkboxes are not ours. Creating a form is not retried on a Meta
outage (a retry could make a second form).

**Page lead subscription (one business per Page).** `POST …/connections/meta/pages/{assetId}/lead-webhook`
(Owner, Admin; the Page must be selected, which needs the Owner):

1. claims the Page for this business through the narrow store below. Another business already
   receiving its leads → 409 `page_already_linked` and nothing changes (leads are personal data:
   one lead never reaches two businesses);
2. then asks Meta (`POST /{page-id}/subscribed_apps`, `subscribed_fields=leadgen`, Page token).
   Meta refusing → `leadWebhookStatus: failed` with `leadWebhookFailure` (`permission_missing`,
   `page_token_missing`, `meta_error`), which also frees the Page; Meta down → 503, the Page as it was.

A unique index on the Page ID alone is impossible (CLAUDE.md rule 2: `business_id` first in every
index), so the claim takes a transaction-scoped advisory lock on the Page ID: two claims at the same
moment run one after the other. A Page stops sending leads here (`not_subscribed`, logged
`meta.lead_webhook_changed` with the cause, and our app's subscription removed on Meta with the app
token, best effort) on unsubscribe, deselection, a sync that finds it unusable or gone, disconnect,
and Meta's deauthorise or data deletion.

**`@marketing-os/db/meta-webhooks` (approved narrow exception, CLAUDE.md rule 8, D14).** Meta's lead
webhook names a Page, not a business, so finding the business is a cross-business read. Like
`meta-callbacks` it is a subpath importable only by apps/api and apps/worker (ESLint
`eslint/database-guard.js` + `packages/db/src/guards.test.ts`). It reads only `business_id` of Page
rows in `connected_assets` (kind, Meta ID, lead-webhook status, connection active or expiring,
business not deleted) and does the claim above. It is the one place that turns a Page ID into a
business.

**The webhook** (`GET`/`POST /api/v1/webhooks/meta`, public, listed as such in the isolation suite):

- GET: Meta's handshake, `hub.verify_token` compared in constant time with `META_WEBHOOK_VERIFY_TOKEN`
  (environment, platform config) → `hub.challenge` as text; otherwise 403.
- POST, in order: `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with our app secret,
  constant-time; app.ts keeps this one path's body as bytes) → 401 when bad or missing, nothing read
  or stored; each `leadgen` change → the business (narrow store); unknown Page → logged with IDs only
  and ignored; in that business's context, the change is stored in `webhook_events` (unique
  `(business_id, platform, event_key)`, key `leadgen:{page}:{lead}`, so Meta's retries are ignored)
  and `meta.lead_process` queued in the same transaction (outbox); 200 at once. A database outage
  answers 503, so Meta retries (for up to 36 hours) and no lead is lost.

**Processing** (`meta.lead_process`, worker): reads the lead (`GET /{lead-id}`, Page token), then one
serializable transaction writes the lead (`meta_leads`, unique `(business_id, meta_lead_id)`), its raw
payload (`meta_lead_payloads`, expires 30 days later), the contact through `findOrCreateContact`
(phone to E.164 in the business country, email lower-cased, matched on phone then email, filled only
where empty, duplicates flagged, source `ad_lead`, lead status New for a new contact), the timeline
entry `ad_lead.received`, consent (only a ticked box of our form, per channel, with its exact
wording: a phone is not WhatsApp consent and an email is not email consent), the call reminder
`lead.new` to Owners and Admins (link to the contact; the form's name only, no personal data), the
domain event `lead.received` (outbox, once per lead) and the activity entry `meta.lead_received`
(IDs only). There is no "assigned user" on a contact yet, so only Owners and Admins are notified. A
lead without a usable phone or email is still stored (`no_contact`) and the team is notified with a
link to the lead. Imported contacts never emit `lead.received` (D24).

**Safety net** (`meta.leads_safety_net`, a hidden system task every 15 minutes while a Page is
subscribed; it repeats in place: one row per business). It reads recent leads
(`GET /{form-id}/leads`, `time_created` after the previous read minus 10 minutes) only for forms
with a lead or created in the last 30 days, at most 50 forms per run, through the per-business
limiter. Leads already stored are skipped; the unique Meta lead ID stops any duplicate. There is no
campaigns table yet, so "active campaigns" is not part of the filter; add it when campaigns land.

**Raw data clean-up** (`meta.leads_cleanup`, hidden system task): deletes raw payloads 30 days after
they arrived and webhook events older than 30 days; it runs when the oldest is due and repeats while
any are left. The lead row (IDs, outcome) stays; the answers stay on the contact and its timeline.
Contact erase ("delete my data") also deletes the contact's leads and their payloads.

**Several deployments behind one Meta app:** built on day 22, see "Forwarder" below.

**To check live once the Meta app exists** (in addition to the day 13 and day 15 lists):

1. App Dashboard → Webhooks → Page object: callback URL `https://<api host>/api/v1/webhooks/meta`,
   verify token = `META_WEBHOOK_VERIFY_TOKEN`; subscribe the `leadgen` field. The handshake succeeds.
2. `POST /{page-id}/subscribed_apps` with `subscribed_fields=leadgen` and the Page token works with
   the system-user setup (permissions `pages_manage_metadata`, `pages_show_list`, `leads_retrieval`,
   `pages_read_engagement`, `ads_management`), and `DELETE` with the app token removes it.
3. Meta's Lead Ads Testing Tool: a test lead reaches the webhook with a valid signature, and
   `GET /{lead-id}` returns `field_data`, `custom_disclaimer_responses` (`is_checked` "1"/""),
   `campaign_id`, `adset_id`, `ad_id`, `is_organic` (not all confirmed in the reference).
4. `POST /{page-id}/leadgen_forms` accepts our `questions`, `privacy_policy`, `thank_you_page`,
   `custom_disclaimer` (checkbox `key`, `is_required: false`, `is_checked_by_default: false`) and
   `locale` (`EN_US` style); the field names of standard questions in `field_data` (`full_name`,
   `phone_number`, `email`, `city`).
5. `GET /{page-id}/leadgen_forms` (the reference page calls it not readable; the guide shows it) and
   the `status` values of a form.
6. `GET /{form-id}/leads` with `filtering` on `time_created` (documented on the ad edge).
7. Meta's leads access permissions on the Page (Leads Access Manager) allow our app.

## Day 17 changes (27 Dec 2026)

Follow-ups to day 16. Where they differ from "Day 16 results", these rules hold.

**Webhook rate limit.** A `POST /api/v1/webhooks/meta` with a **valid signature** does not count towards
the general per-IP limit and is never answered 429: Meta sends a busy form's leads as many calls from a
few addresses. The signature check is first and cheap (one HMAC over the raw body, at most 1 MB,
constant-time, worked out once per request). The handshake (GET) and calls with a missing or wrong
signature stay under the general limit, and using it up never blocks Meta's signed calls.

**Safety net fairness.** At most **20 forms per business and run** (`SAFETY_NET_MAX_FORMS`), the least
recently checked first (`lead_forms.last_checked_at`, never checked before all), so with more than 20
forms each run takes the next ones: 100 forms are all checked within five runs (75 minutes). Each
business has its own task, so one business's forms never use up another's turns.

- All forms on a subscribed Page that are not archived or deleted take part. The day 16 filter "a lead
  or created in the last 30 days" is gone: an old form can get leads again.
- `last_checked_at` moves on for every form tried, also when Meta refuses it, so one bad form never
  holds up the others. `leads_checked_at` (what was read up to) moves only after a good read, so the next
  read starts where the last good one ended, at most 30 days back.
- When Meta is down or slowing us, the run stops and the forms not reached keep their place.

**Targeting for campaign drafts** uses the same connection, client and per-ad-account line (D26). A token
Meta refuses during any member's request is recorded as the system (D26).

**One contact-matching path** for imports, leads and public forms: D19 "Day 17".

**Returning leads.** When a lead matches an existing contact:

| Lead status before | After     | Team notification (`lead.new`)  |
| ------------------ | --------- | ------------------------------- |
| Lost               | New       | "A lost lead enquired again"    |
| Customer           | Customer  | "An existing customer enquired" |
| New, Contacted     | unchanged | "New lead from Facebook"        |

Lost → New writes `lead_status.changed` on the timeline (by the system, reason "Re-enquired", data
`cause: "re_enquired"`) and `contact.lead_status_changed` in the activity log. The timeline always gets
`ad_lead.received` with the form's name and Meta's campaign, ad set and ad IDs (now also
`previousLeadStatus`). Notifications name the form, never the person.

**Privacy policy link.** The Business Brain has an optional field `links.privacyPolicy` ("Privacy policy
page", https only, with the same accept and draft rules as every field; never written by AI). The
website scan suggests it when it finds the link, by pattern: the link's words ("privacy policy",
"privacy notice", "privacy") or its address (`/privacy-policy`), on the business's own site or a policy
service such as iubenda or termly; never another company's policy. `privacyPolicy` in
`POST …/lead-forms` is now optional: left out, the accepted Brain value is used; with neither, 400
`privacy_policy_required` on `privacyPolicy`.

## Forwarder (day 22, 28 Dec 2026)

Raja's direction of 26 Dec 2026, built and **off by default**. Meta allows one webhook, one deauthorise and one data-deletion address
per app, and one shared app serves every client. So GrowSpark's own deployment (the **hub**) receives Meta's calls and passes each one
to the right client deployment (a **spoke**). Setting it up for a client: `infra/new-instance.md`, step 10.

**Platform configuration** (environment, API and worker): `FORWARDER_MODE` = `off`, `hub` or `spoke`, `FORWARDER_NAME`, and

- hub: `FORWARDER_SPOKES` = `name|https://api address|name of the secret's variable`, separated by commas, and that variable per spoke;
- spoke: `FORWARDER_HUB_URL` and `FORWARDER_SECRET`.

With anything missing or two spokes sharing a secret, the server does not start. The problem names the variable, never its value.

**What goes where**

- **A lead** goes only to the deployment that has its Page. The hub's own Pages are found in its own tables, as before, and handled in
  the process: the hub is also its own spoke, without a call to itself. A Page that nobody has is ignored, as before.
- **A removal or a data deletion** goes to every spoke, because Meta names a person, not a deployment. The hub answers Meta at once
  with the one confirmation code and the address of its own status page. That page says "completed" when the hub and every spoke are
  done. The hub asks a spoke again until it says so.
- **A spoke** handles a forwarded event with the same code as one from Meta. Only the signature it checks is another.

**One Page, one deployment.** Turning leads on asks the hub first, then Meta. Taken elsewhere: 409 `page_already_linked_elsewhere`.
The hub does not answer: 503, and nothing is turned on. Turning leads off releases the Page. Every 15 minutes a spoke also tells the
hub its whole list, which mends a lost release and fills a new hub. A conflict in that list goes to the error log. The Pages of a deployment taken off the
hub's list are free again when the hub's worker starts.

**Signatures.** HMAC-SHA256 with a secret per spoke, over the version, spoke, route, time, a nonce and the hash of the exact body. Good
for 5 minutes, each nonce once (`forwarder_nonces`). Wrong, old and repeated ones are the same 401. Forwarder off, or the other kind
of deployment: 404. The secrets are never stored in the database or logged.

**What the hub keeps:** the IDs of the lead, Page, form and ad, the deployment's name, the delivery status and a short error code.
Never a lead's answers. Meta's user ID leaves the hub only as a SHA-256 hash; it is a pseudonym, not anonymous. Three global tables
(`docs/global-tables.md`), reached only through `@marketing-os/db/meta-forwarder` (API and worker). Across businesses that store
reads one thing: the Meta IDs of the Pages with leads on.

**When a spoke is down:** tried again after 5 seconds, then less and less often, at most every 15 minutes. A lead is given up after
2 days, a removal after 14. That goes to the error reporter; `pnpm forwarder:failed` lists it and `-- --retry` puts it back in line.
Delivered leads are deleted after 30 days, failed ones after 90. Removals stay, because the public status page reads them; a failed one
stays "in progress" there.
A spoke's own check every 15 minutes (day 16) still finds a lead that never arrived.

**A timer, not a job:** forwarding belongs to no business, so like the outbox relay it runs on a timer in the worker (rule 8 covers
jobs of a business).

**Stored completely or not at all (day 23; closes a gap from day 13):** a removal or deletion request, the job of every
business it concerns and, on a hub, the delivery to every spoke are written in one transaction. If any of it cannot be
stored, nothing is, and the answer is a 5xx, so Meta (or, on a spoke, the hub) asks again and the next try does all of it.
We never answer 200 for a request that is not safely stored. For this `@marketing-os/db/meta-callbacks` also writes the
outbox rows of those jobs, each for the business of its own connection; it still reads only `(business_id, id)`.

**To check live:** one real removal and one real test lead through a hub to a spoke, and that Meta still accepts our answer time.

## Not chosen

- **Per-ad-account queues with BullMQ Pro "groups"** (day 15): paid. The Redis limiter above gives
  the same isolation for free.
- **User access token** (long-lived, 60 days): needs the person to come back every two months and
  breaks when they leave the business; Meta recommends the system-user token for this use.
- **Business ID in the callback path**: Meta needs each redirect address listed exactly.
- **A user route for complete that finds the business from the state**: every business route keeps
  the business in its URL (D5) and is covered by the route registry and the isolation suite.
- **Live asset list from Meta on every GET**: slow, rate-limited, and fails when Meta is down.
