# Contract request: Connect with Facebook and the Meta asset picker (Week 2, day 13)

From: Developer B (web) · To: Developer A (contracts, API, Meta connector) · Status: **open**, 17 Dec 2026

The Week 2 Backend Plan (day 13) gives Developer A the Meta connector, the connect flow (start →
Facebook → callback → complete), missing-permission handling, disconnect, Meta's deauthorise and
data-deletion callbacks and the daily token check. The Frontend Plan gives Developer B Settings →
Connected accounts: the Connect with Facebook button, the callback page (passes the code and state
only), the status, the missing-permission message, reconnect, disconnect and the re-login prompt.

## What exists on `main` (9752a3e)

- `packages/contracts/src/shared/`: **no Meta, connection or asset contract.** `permissions.ts`
  has `business.owner` ("Connected accounts … with re-login"); `accounts.ts` has the 403
  `reauth_required` reason and `reauthRequiredDetailsSchema`.
- `apps/api`: **no Meta or connection route.** `auth/connected-account-change.ts` gives the
  `CONNECTED_ACCOUNT_CHANGE` route options (`business.owner` + `recentLogin`); the router refuses to
  start without them.
- `packages/db`: `SecretKind` has `meta` and `meta_page`; `SecretStatus` has `active`, `expiring`,
  `needs_reconnect`, `revoked`. No `connected_accounts` or `connected_assets` table.
- `apps/web`: `useReverifiedAction` (Clerk re-verification on `reauth_required`, then one retry).
- No `packages/connectors`, no Meta decision in `docs/decisions/`. The Week 2 plan's "D11"
  (Graph API version) and "D12" (token type) are not recorded, and their numbers clash with the
  recorded D11 (delete rules) and D12 (composite keys).

Until the contract lands, the web app has **callback-driven components only**
(`apps/web/src/components/meta/`): no endpoint function, no MSW handler, no route, no adapter.
Props are UI types (`meta-model.ts`); one adapter will map the official shapes to them.

**Nothing below is a committed API shape.** Routes are quoted from the Week 2 Backend Plan; every
field name is **pending Dev A confirmation**.

---

## 1. Connection status (GET)

1. **Route.** Is there a `GET /businesses/{id}/connections/meta` (or a list of connections), for
   every member? The UI shows it to all roles and lets only the Owner change it.
2. **Shape.** The UI needs: status; the Facebook account's display name; who connected it (member
   name); connected at; access ends at (if Meta gives one); last checked at (daily job); why it
   needs a reconnect; the missing permission names; disconnected at. Never a token, token type,
   app-scoped user ID or scopes string beyond the missing list.
3. **Statuses.** The UI uses `not_connected`, `active`, `expiring`, `needs_reconnect`, `revoked`,
   following `SecretStatus`. Is "not connected" a 404, `null`, or a status? Is an expired token
   `needs_reconnect` (reason `token_invalid`), or its own status?
4. **Reconnect reasons.** `missing_permissions` (with the list) and `token_invalid`. Others (Meta
   app removed by the user, deauthorise callback received, business portfolio access removed)?

## 2. Start (POST …/connections/meta/start)

5. **Response.** The plan says it returns Meta's login URL. Just `{ url }`? Does the web app send
   the browser there with `window.location.assign`, in the same tab? (No pop-up in the UI.)
6. **Roles and re-login.** `...CONNECTED_ACCOUNT_CHANGE` (Owner + sign-in within 10 minutes)? The
   web app wraps the call in `useReverifiedAction`, so a 403 `reauth_required` opens Clerk's
   re-verification and retries once. Is reconnect the same route?
7. **Errors.** Which codes: `CONFLICT` when already connected? `SERVICE_UNAVAILABLE` when Meta is
   down (D9)? `RATE_LIMITED`?

## 3. Callback page and complete (POST …/connections/meta/complete)

8. **Redirect address.** Which path does Meta redirect to? The plan says "our frontend callback
   page", listed in the Meta app per deployment. Meta needs exact addresses, so B proposes one fixed
   path without the business ID, for example `/connections/meta/callback`, with the business in the
   server-side state record. Agreed? If the path must carry the business ID, which one?
9. **What the page sends.** Only `code` and `state`, with the user's normal sign-in token. Body
   `{ code, state }`? Which business ID is in the URL if the path has none: does the API read it
   from the state?
10. **Response.** The connection object (as in item 2), so the page can say "connected" only when
    the server confirms? With missing permissions, is it 200 with `needs_reconnect`, or an error?
11. **Errors.** State unknown, used, expired (10 minutes) or for another user or business: one
    error code and message (no hint which)? A code exchange that Meta refuses? The UI shows
    "The connection was not saved" plus the message, and offers to start again.
12. **Re-login on complete.** Does complete also need a recent sign-in? If so, a slow Facebook
    sign-in (over 10 minutes) fails on return. B suggests: the state proves the Owner started it.
13. **Cleaning the URL.** Once its route exists, the page will read `code` and `state`, then replace
    the address without them, so they are not kept in history or sent as a referrer. Fine with the
    API?
14. **Facebook's errors.** On `error=access_denied&error_reason=user_denied` the page shows "You
    closed Facebook before finishing" and sends nothing. Other `error` values show a generic
    message; Facebook's `error_description` is **not** shown (anyone can put text in a link). Is
    there any case where the API needs to hear about a cancel?

## 4. Disconnect

15. **Route and result.** `DELETE …/connections/meta` (Owner + recent sign-in)? Response 204, or
    the connection with `revoked`? Does it also clear the chosen assets?
16. **Wording.** The UI says nothing is deleted on Facebook, and Marketing OS stops managing ads,
    reading Pages and collecting leads through it. Correct? Do running campaigns keep running on
    Facebook?

## 5. Assets

17. **List.** `GET …/connections/meta/assets`? Kinds: business portfolio, ad accounts, Pages,
    Instagram accounts, Pixels (plan, step 4). Per asset the UI needs: Meta's ID, kind, name, one
    detail line, and why it cannot be used (V1 plan 3.1 step 5: account status, currency, payment
    method, linked Page and Pixel). Which of those come as fields (`accountStatus`, `currency`,
    `hasPaymentMethod`) rather than text?
18. **Paging.** Cursor pagination (default 20, max 100), or the whole list (a business rarely has
    more than a few dozen)? The picker searches and filters in the browser, so the whole list is
    simpler.
19. **Selection.** Assets are chosen in Facebook's window. Does Marketing OS also keep its own
    choice of which ones to use (the picker), or is everything shared also "in use"? If there is
    a choice: which kinds allow one (ad account? Pixel?) and which several (Pages, Instagram)?
20. **Save.** Route (`PUT …/connections/meta/assets/selection` with `{ ids }`?), permission (Owner
    only, like other connected-account changes, or `business.settings`?), re-login, idempotency,
    response (the saved IDs). Errors: an ID that is not shared (400 with `details`)? An asset that
    became unusable?
21. **Refresh.** Does the list refresh on every GET (calls Meta) or from `connected_assets` with a
    "last synced" time and a refresh action?
22. **Permission-denied.** When Meta returns "permission missing" (for example no
    `pages_show_list`), does the asset list answer 403 with a reason the UI can show, or an empty
    kind plus `needs_reconnect`?

## 6. Errors and limits

23. Meta errors mapped to "token expired, reconnect", "rate limited, back off" and "permission
    missing" (plan): which API codes and `details.reason` values reach the web app?
24. Rate limits on start, complete and the asset list?

## 7. Product and legal (Raja)

25. The permission wording shown when something was not granted (`meta-model.ts`,
    `META_PERMISSION_LABELS`) and the text before connecting.
26. Privacy policy, terms and data-deletion text (Frontend Plan: from Raja and the legal adviser by
    day 13) and where the data-deletion status page lives (Meta's callback returns a status link).
