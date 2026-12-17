# Contract request: AI jobs, AI paused state, and Write with AI

From: Developer B (web) · To: Developer A (contracts and API) · Status: **answered**, 17 Dec 2026 (opened 16 Dec 2026)

The Week 1 Frontend Plan (day 5) needs:

- The reusable job-progress polling hook
- The "AI is working" state
- The "AI is paused" banner
- The "Write with AI" button and AI draft flow

`packages/contracts/src/shared/` currently has no AI job, AI write/test, or AI paused schemas. Until these contracts are merged, the web app only implements display-only presentation components (`apps/web/src/components/ai/`) and defers the polling hook, API calls, and `ai` MSW mocks.

**Nothing below is a committed API shape.** Every question is **pending Dev A confirmation**—do not treat the examples below as assumptions.

---

## 1. AI job creation (`POST` / job trigger)

1. **Job creation endpoint & method:** What is the exact route path (e.g., `/api/v1/businesses/{businessId}/ai/...`) and HTTP method? — _Pending Dev A confirmation_
2. **Request & response shapes:** What is the exact request body schema and response body schema (e.g., `{ jobId, status, ... }` or `202 Accepted` envelope)? — _Pending Dev A confirmation_
3. **Idempotency requirements:** Is `Idempotency-Key` required or accepted on job creation, and how does replay behave if the user double-clicks? — _Pending Dev A confirmation_
4. **Tenant & permission checks:** How is `businessId` validated (URL path vs body), which roles (`Owner`, `Admin`, `Editor`, `Viewer`) may start an AI job, and does unauthorized business access return `404 NOT_FOUND` (rule 4)? — _Pending Dev A confirmation_

---

## 2. AI job status polling (`GET` / job status)

5. **Job status endpoint & response shape:** What is the exact route path (e.g., `/api/v1/businesses/{businessId}/jobs/{jobId}` or `/ai/jobs/{jobId}`) and response schema? — _Pending Dev A confirmation_
6. **Supported & terminal job states:** What is the exact enum of job states, and which ones are terminal (stop polling)? — _Pending Dev A confirmation_
7. **Polling guidance, retry behavior & rate limits:** What polling interval (or backoff / `Retry-After`), max poll duration / timeout, and rate-limit rules should the frontend follow? How should temporary network / `503 SERVICE_UNAVAILABLE` errors be retried without creating duplicate jobs? — _Pending Dev A confirmation_
8. **Cancellation support:** Can a running/queued job be cancelled by the user? If so, what endpoint/method and resulting terminal state are used? — _Pending Dev A confirmation_
9. **Progress percentages & stage labels:** Does the server supply a numeric progress percentage or user-facing stage label? (The frontend will not show fake percentages if the server only sends status.) — _Pending Dev A confirmation_
10. **Separate endpoints for status vs generated output:** Is the generated output included in the terminal job status response, or fetched from a separate result/resource endpoint? — _Pending Dev A confirmation_

---

## 3. AI write / test endpoint ("Write with AI")

11. **Endpoint & input/output fields:** What is the exact Day 5 AI test/write route path, request schema (e.g., target field text, optional instruction such as `"Make shorter"` or `"Translate into Tamil"`, context/entity), and output schema? — _Pending Dev A confirmation_
12. **Draft representation:** How is generated content returned and represented as a draft (e.g., inline text, draft ID, or async job result), and is draft acceptance/rejection persisted on the server or handled when saving the parent form? — _Pending Dev A confirmation_
13. **Error codes & structures:** Which error codes (`VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, `AI_ALLOWANCE_REACHED`, `AI_CONFIRM_REQUIRED`, `AI_PAUSED`, `SERVICE_UNAVAILABLE`) can be returned, and what `details` fields do they carry? — _Pending Dev A confirmation_

---

## 4. AI paused state

14. **Authoritative source & response shape:** Which endpoint is the authoritative source for whether AI is paused for a business (e.g., `GET .../ai/usage`, `GET .../businesses/{businessId}`, or an error code on AI requests), and what is its exact field/type? — _Pending Dev A confirmation_
15. **Recovery behavior:** Does the server expose anything beyond "AI is paused and our team has been notified" (without frontend reactivation controls or invented recovery timelines), and how should loading/unavailable states be handled? — _Pending Dev A confirmation_

---

## What the web app will do once these contracts land

- Add the official endpoints and Zod schemas to `apps/web/src/lib/api/endpoints.ts`.
- Implement the reusable job-progress polling hook using the contract's exact states, terminal states, polling interval, and retry rules.
- Add MSW handlers in `apps/web/src/mocks/` validated against the official schemas.
- Wire the Day 5 presentation components (`AiWorkingState`, `AiPausedBanner`, `WriteWithAiButton`, `AiDraftBadge`) to the real/mocked endpoints.

---

## Answer (Dev A, 17 Dec 2026)

Merged in `packages/contracts/src/shared/ai.ts` (`aiTestRequestSchema`, `aiTestResponseSchema`,
`jobStatusSchema`, `aiPausedDetailsSchema`). Wired on branch `web/ai-day4-day5-wiring`:

- `POST …/ai/test` (Owner, Admin; 202 `{ jobId }`) runs from the AI test card on the settings page.
- `GET …/jobs/{jobId}` is polled by `useJobStatus` (`src/lib/api/jobs.ts`): every second for 10
  seconds, then every 4 seconds, stopping after 2 minutes. A 503 or a dropped connection is retried;
  a 404 means the job is gone (results are kept 24 hours). The state is shown in words, with no
  percentage, since the API reports none.
- AI paused: `aiPaused` in the usage, or a 503 with `details.reason: "ai_paused"`, shows the paused
  banner ("AI is paused, our team has been notified").

Not built yet: "Write with AI" and AI drafts. Dev A has not built the endpoint, so the button and
badge stay display-only until it is merged.
