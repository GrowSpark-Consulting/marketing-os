# Staging handoff for Developer B (Week 1, day 7)

From Developer A, 17 Dec 2026. Answers `apps/web/docs/day7-staging-blockers.md`.

**Short version:** the staging **web app** is live, but the staging **API is not**. We cannot add a
payment method to Render yet, so the API, worker and Key Value deploy in the week of 21 Dec 2026
("pending: Render card"). Until then, build and test against the **local API**; the contracts, the
OpenAPI file and the test users are ready now.

## What you can use now

| Item             | Where                                                                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Staging web URL  | **`https://marketing-os-staging-ten.vercel.app`** (note `-ten`: the address without it was taken). Sign-in works; API calls fail until Render   |
| Local API        | `README.md` > Local setup: `pnpm infra:up`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm dev` → `http://localhost:4000`                             |
| OpenAPI          | `docs/api/openapi.json` (OpenAPI 3.1, generated from `packages/contracts`; CI fails if it drifts). Locally: `http://localhost:4000/api/v1/docs` |
| Shared contracts | `packages/contracts/src/shared/`: `accounts`, `ai`, `actions`, `approvals`, `notifications`, `activity`, `idempotency`, `api`, `permissions`    |
| Clerk            | The Marketing OS Development instance. Use its keys locally too, so the test users work there. Keys are in the team password manager only       |
| Test users       | Below; sign in with the email, then code **`424242`**                                                                                           |

### Test users (Clerk Development instance)

The `+clerk_test` emails receive no real email; the verification code is always `424242`. They
have **no password**: sign in with the email, then the code.

| Seat     | Email                                | Role once seeded                                                   |
| -------- | ------------------------------------ | ------------------------------------------------------------------ |
| `owner`  | `mos-owner+clerk_test@example.com`   | Owner of "[test] Staging A"                                        |
| `admin`  | `mos-admin+clerk_test@example.com`   | Admin of Staging A                                                 |
| `editor` | `mos-editor+clerk_test@example.com`  | Editor of Staging A                                                |
| `viewer` | `mos-viewer+clerk_test@example.com`  | Viewer of Staging A                                                |
| `ownerB` | `mos-owner-b+clerk_test@example.com` | Owner of "[test] Staging B" (use it for "another business" checks) |

Your Playwright suite (`apps/web/e2e/smoke.spec.ts`) signs in with a password
(`E2E_OWNER_PASSWORD`). These users use the email code instead, so the sign-in helper needs a code
step (or tell me if you want a password set on some of them).

**Seed the same businesses locally** (needs `CLERK_SECRET_KEY` in your local `.env`):

```sh
STAGING_TEST_USERS="owner=mos-owner+clerk_test@example.com,admin=mos-admin+clerk_test@example.com,editor=mos-editor+clerk_test@example.com,viewer=mos-viewer+clerk_test@example.com,ownerB=mos-owner-b+clerk_test@example.com" pnpm staging:seed
```

It creates "[test] Staging A" with all four roles, "[test] Staging B", and an Editor's pending
approval (a fake broadcast) in A, then prints the IDs. Running it again reuses what exists.
`pnpm staging:cleanup` (same variable) soft-deletes the `[test]` businesses. In PowerShell, set the
variable first: `$env:STAGING_TEST_USERS="owner=…"`.

## What waits for Render (week of 21 Dec 2026)

| Item                               | Then                                                                                |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| Staging API URL                    | Planned `https://marketing-os-staging-api.onrender.com` (I confirm it after deploy) |
| OpenAPI on staging                 | `<API>/api/v1/docs` and `<API>/api/v1/openapi.json`                                 |
| Staging test data and business IDs | I run the seed on staging and add the IDs here                                      |
| Playwright against staging         | `PLAYWRIGHT_BASE_URL` = the web URL, once the API answers                           |
| Invitation emails                  | Only to the Resend account owner's address until our domain is verified             |

When the API exists, the Vercel project's `NEXT_PUBLIC_API_URL` is set to its address and the web
app is redeployed (`NEXT_PUBLIC_*` values are built in).

## Answers to `apps/web/docs/day7-staging-blockers.md`

| Blocker                             | Answer                                                                                                                            |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Staging frontend URL                | `https://marketing-os-staging-ten.vercel.app`                                                                                     |
| Staging API URL                     | Pending: Render card (above)                                                                                                      |
| Clerk staging keys and CORS         | Development instance keys in the password manager. The API accepts a session only from `CORS_ORIGINS` = the web URL (`azp` check) |
| OpenAPI documentation / spec        | `docs/api/openapi.json` now; staging URL after Render                                                                             |
| Staging test users and roles        | The five users above (created in Clerk 17 Dec 2026)                                                                               |
| Test data set-up and cleanup guide  | `pnpm staging:seed` / `pnpm staging:cleanup` (above); on staging they need `-- --confirm staging` and refuse production           |
| Missing shared contracts (days 4–6) | Done on days 4–6: `ai.ts` (usage, estimate, jobs, paused), `approvals.ts`, `notifications.ts`, `activity.ts`                      |
| Playwright set-up                   | Yours (`apps/web/e2e`, merged in PR #25); see the password note above                                                             |

Your newer requests (Brain, contacts, onboarding, media, R2) are Week 2 work and are answered
separately.

## Rules to remember

- A `NOT_FOUND` on a business route means "no access": show the neutral page (never a 403).
- The business ID comes from the URL path, never from browser storage.
- Staging data is test data only: use the `[test]` businesses; never invite real customers.
