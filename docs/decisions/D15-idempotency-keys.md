# D15: Idempotency-Key storage and behaviour

**Status:** Decided, 16 Dec 2026 (day 6). Implemented on day 6. Applies to every create and send
request from now on (Developer A and Developer B).

## Problem

CLAUDE.md "API conventions" says the `Idempotency-Key` header is accepted on create and send
requests, and the Week 1 plan (day 6) says a repeat returns the stored response for 24 hours and the
same key with a different body returns `CONFLICT`. It does not say where keys live, whose they are,
what is stored, or what happens while the first request is still running. Two routes also run before
any business exists (create a business, accept an invitation), so a business-owned table cannot hold
their keys.

## Decision

1. **Two tables.**
   - Business routes: `idempotency_keys`, business-owned (`business_id` first), unique per
     `(business_id, user_id, key)`, reached only through the tenant client.
   - User routes that run before a business exists (`POST /businesses`, `POST /invitations/accept`):
     `user_idempotency_keys`, a **global** table (listed in `docs/global-tables.md`), unique per
     `(user_id, key)`, always filtered by the signed-in user's ID. Internal raw-client code in
     packages/db, like the identity store.
2. **A key belongs to one user.** Another user's identical key is a different key: it never replays
   someone else's response.
3. **Checked after sign-in, membership and the permission check**, so a replay never shows a response
   to someone who may not make the request. A route opts in with `idempotent: true` in the route
   registry (`apps/api/src/routes/business-routes.ts`).
4. **Only 2xx responses are stored** (status and JSON body), for **24 hours**. Any other response
   frees the key, so a corrected retry with the same key runs.
5. **Same key, same request** (method, path, body with keys in any order) → the stored response with
   the header `Idempotent-Replayed: true`. Nothing runs twice.
6. **Same key, different request** → 409 `CONFLICT`, `details.reason: idempotency_key_reused`.
7. **Same key while the first request still runs** → 409 `CONFLICT`,
   `details.reason: idempotency_request_in_progress` (retry in a few seconds). A request that crashed
   holds its key for at most 60 seconds; then a retry takes it over.
8. **Invalid key** (not 1–200 of letters, digits, `.`, `_`, `-`, `:`) → 400 `VALIDATION_ERROR`.
9. Without the header, requests run normally; a double click on approve is still safe without a key
   (D16: the second gets 409 `approval_not_pending`).

## Where

- Contracts: `packages/contracts/src/shared/idempotency.ts` (header names, key format, conflict
  reasons in `IDEMPOTENCY_CONFLICT_REASONS`, separate from `CONFLICT_REASONS` so the web app's typed
  message maps keep compiling).
- Stores: `packages/db/src/idempotency.ts`. Middleware: `apps/api/src/middleware/idempotency.ts`.
- Routes with keys today: create business, accept invitation, create invitation, AI test, POST
  actions, approve, reject, cancel.

## Consequences

- Expired keys stay in the tables until a clean-up job removes them (Week 2, with the scheduled task
  registry). They are never replayed after 24 hours.
- `idempotency_keys` cascades with its business and `user_idempotency_keys` with its user (D11): a
  stored response is a short-lived cache, not history.
