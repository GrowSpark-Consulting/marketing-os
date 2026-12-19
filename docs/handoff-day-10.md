# Handoff: day 10 (Developer A), stopped 18 Dec 2026

Branch `day-10-meta-contracts-onboarding` (from `main` after PR #39). Stopped early because the
usage limit was near. No PR opened yet.

## Group A: Meta Connect contracts

**Done (committed on this branch)**

- `packages/contracts/src/shared/connections.ts`: the full contract. Routes in the header: status,
  start, complete, disconnect, assets, selection, refresh, and the public data-deletion status. It
  also has the statuses, reconnect reasons, `META_PERMISSIONS`, asset kinds with their fields,
  `META_ASSET_SELECTION_LIMITS`, the error reasons and the data-deletion status schema. It is
  exported from `src/index.ts`.
- `packages/contracts/src/shared/connections.test.ts`: 10 tests, passing locally.
- `docs/decisions/D23-meta-connection.md` records the Week 2 plan's "D11" (API version) and "D12"
  (token type), the contract decisions, the open points for day 13 and the options not chosen.
  `docs/decisions/README.md` has the new row and the mapping line.
- `docs/api/week-2-contract-answers.md` has a new section answering
  `meta-connect-and-assets.md` items 1–26, ready to forward to Developer B.

**Half-done**

- Final check: `pnpm check` was running when we stopped. Its result is in the commit message (or
  re-run it).
- `origin/main` was fetched but **not merged** into the branch. Merge it before the final check
  (CI tests the merge).

**Not started**

- The PR for Group A, and waiting for CI.

## Meta docs checked (18 Dec 2026)

- https://developers.facebook.com/docs/facebook-login/facebook-login-for-business
- https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow
- https://developers.facebook.com/docs/facebook-login/guides/access-tokens/
- https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
- https://developers.facebook.com/docs/facebook-login/guides/permissions/request-revoke
- https://developers.facebook.com/docs/graph-api/reference/debug_token
- https://developers.facebook.com/docs/graph-api/securing-requests
- https://developers.facebook.com/docs/graph-api/changelog: newest is v27.0 (4 Nov 2026)
- https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
- https://developers.facebook.com/docs/marketing-api/reference/ad-account
- These answered 404, so they are not confirmed: the Login for Business "configurations" sub-page,
  the deauthorize-callback page and the access-token expiration page.

## Open points for day 13 (details in D23)

1. With a system-user token, how to list the assets the client shared. Test against the real app:
   `/me/adaccounts`, `/me/accounts`, the portfolio's assets, and `granular_scopes` `target_ids`.
2. Whether the code exchange needs `redirect_uri` (the two pages disagree; send it). Meta does not
   document how long a code lives.
3. Whether we need Page tokens (`meta_page`) for lead webhooks and posts, or the system-user token
   is enough.
4. `instagram_basic`, and possibly `instagram_manage_insights`, are not in V1 plan 3.1. That is a
   scope change: Raja to confirm.
5. The deauthorise callback payload (its doc page was unavailable).
6. The system-user token's expiry setting in the Meta app (recommend "never").
7. Tables in `a-meta.prisma`: `connected_accounts`, `connected_assets`, `meta_connect_states`,
   `meta_data_deletions`. Delete rules per table (D11) and composite keys (D12).
8. Permission wording and the text shown before connecting: Raja.

## Next steps (in order)

1. `git fetch && git merge origin/main`, then `pnpm check`, and fix anything that fails.
2. Open ONE PR for Group A (contract, D23, answers, this handoff) with `gh`. Wait for CI.
3. Give Nithisha the PR link and the answer list: the `meta-connect-and-assets.md` section in
   `docs/api/week-2-contract-answers.md`, forwarded as-is.
4. After she merges: start a new branch from `main` for the rest of Day 10.
   - The chat onboarding backend, following `shared/onboarding.ts` and D18: questions as data;
     answer, skip and back; finish rules; suggestions with the starter-pack fallback.
   - The website scan wired to the Day 9 pipeline: `GET …/onboarding/scan`, confirm, and retry up
     to 3 times.
   - The empty dashboard summary (`shared/dashboard.ts`).
   - Tests, including tenant isolation, and proof that onboarding still works with AI down.
   - One PR at the end of Day 10.
