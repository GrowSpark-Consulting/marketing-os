# Day 7 — Staging & Integration Blockers

From: Developer B (web) · Date: 16 Dec 2026 · Branch: `web/week1-days5-7`

Per Week 1 Frontend Plan (day 7), staging integration and Playwright end-to-end smoke tests cannot be completed because the following Dev A deliverables and environment inputs are not yet available.

---

## 1. Missing Staging Handoff Items

| Item                                          | Status  | Owner         | Notes                                                                      |
| --------------------------------------------- | ------- | ------------- | -------------------------------------------------------------------------- |
| Staging frontend URL                          | Missing | Dev A / Infra | Not documented in `docs/` or environment config                            |
| Staging API URL                               | Missing | Dev A         | `apps/web/.env.example` only lists local `http://localhost:4000`           |
| Clerk staging instance keys & CORS allow-list | Missing | Dev A         | Needed to verify staging sign-in, session tokens, and `reauth_required`    |
| OpenAPI documentation / generated spec        | Missing | Dev A         | Not present in repo; no staging OpenAPI URL documented                     |
| Staging test users & roles                    | Missing | Dev A         | No staging Owner/Admin/Editor/Viewer test accounts or test business IDs    |
| Staging test data setup & cleanup guide       | Missing | Dev A         | Needed for safe approval/invitation smoke tests without touching real data |

---

## 2. Missing Shared Contracts (`packages/contracts/src/shared/`)

Currently only `accounts.ts`, `api.ts`, `context.ts`, `health.ts`, and `permissions.ts` exist in `packages/contracts/src/shared/`.

| Day   | Capability                                                                                        | Open Contract Request                                                 | Owner |
| ----- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----- |
| Day 4 | AI usage (`GET .../ai/usage`), estimate (`POST .../ai/estimate`), `"Don't remind me"` persistence | `apps/web/docs/contract-requests/ai-usage-and-estimate.md`            | Dev A |
| Day 5 | AI job creation/status polling, AI write/test route, AI paused state                              | `apps/web/docs/contract-requests/ai-jobs-and-writing.md`              | Dev A |
| Day 6 | Approvals inbox, Notifications, Activity Log                                                      | `apps/web/docs/contract-requests/approvals-notifications-activity.md` | Dev A |

---

## 3. Tooling / Verification Gaps

| Item                                                                           | Status              | Owner             | Notes                                                                                |
| ------------------------------------------------------------------------------ | ------------------- | ----------------- | ------------------------------------------------------------------------------------ |
| Playwright setup (`@playwright/test`, `playwright.config.*`, browser binaries) | Missing             | Dev A / Dev B     | Not installed in root or `apps/web`; smoke tests blocked on staging URL & test users |
| Browser remote debugging (`DevToolsActivePort`)                                | Unavailable on host | Local environment | Prevents automated headless/DevTools viewport checks on `/design`                    |
