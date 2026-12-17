# Week 2 status (Developer B, web)

Branch `dev-b/week2-brain-onboarding`, from `main` at 5c734ee. Living document: one section per
day, updated at each stop.

## 1. Week 1 verification (17 Dec 2026)

Checked against the repository, not against earlier progress reports.

**Gates run on `main` (5c734ee), `apps/web`:** `pnpm test`: 22 files, 175 tests pass.
`pnpm typecheck`: clean. `pnpm lint`: clean. CI (`.github/workflows/ci.yml`) runs lint, format
check, type-check, tests and build for the whole workspace, so `apps/web` is covered.

| Day | Deliverable (DEV-B plan, Week 1)                                   | State                  | Evidence                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------ | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Next.js app, design tokens, base components                        | Done                   | `src/components/ui/*`, `/design`                                                                                                                                                                                 |
| 1   | Vercel preview                                                     | **Not done**           | No Vercel project (week-1-summary open items: "Vercel Pro account", owner B)                                                                                                                                     |
| 2   | Shell under `/b/{businessId}`, sidebar, sign-in/up, MSW setup      | Done                   | `src/components/shell/*`, `src/config/navigation.ts`, `src/app/sign-in`, `src/mocks/*`                                                                                                                           |
| 3   | API client (bearer, request ID, errors, idempotency), team screens | Done                   | `src/lib/api/*` (+ tests), `src/app/b/[businessId]/settings/*`, `src/mocks/accounts.test.ts`                                                                                                                     |
| 4   | AI usage card, heavy-task notice, allowance banners                | Done, wired (PR #18)   | `src/components/ai/*` tests; `endpoints.ts` `getAiUsage`, `estimateAi`; `ai` MSW group                                                                                                                           |
| 5   | Job progress hook, AI working/paused, Write with AI, AI draft      | Done, wired (PR #18)   | `src/lib/api/jobs.ts` + test, `use-ai-task.tsx` + test, `write-with-ai-button`, `ai-draft-badge` + tests                                                                                                        |
| 6   | Approvals inbox, notifications, activity                           | **Presentation only**  | Components + tests exist; not routed, not in nav, no endpoints/mocks. A's Day 6 backend is WIP on `origin/day-6-gateway` (not merged), no shared contract. Request: `contract-requests/approvals-notifications-activity.md` |
| 7   | Staging integration, Playwright smoke tests                        | **Blocked**            | No Playwright config or dependency in the repo; no staging URLs, Clerk staging keys, test users or OpenAPI. `day7-staging-blockers.md`                                                                           |
| 7   | Neutral no-access page                                             | Done                   | `NoAccess` in `src/components/business/business-frame.tsx`                                                                                                                                                      |
| —   | Media-library design (Week 1 deliverable)                          | **Not found**          | No media design document in the repo. Carry to Day 12.                                                                                                                                                           |

Week 1 exit gate: "screens type-check against contracts" passes; "no-access page" passes;
"staging smoke test passes" **does not** (blocked as above). The Day 6 and Day 7 blockers stay
open and are tracked in `day7-staging-blockers.md`.

## 2. Week 2 dependency report

What each day needs from Developer A, and what exists on `main` today.

| Day | B builds                                    | Needs from A                                                                                   | On `main` now                                    | Plan                                                                                         |
| --- | ------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| 8   | Brain editor, draft badges Accept/Reject    | Brain contracts (A day 8); permission for accept/reject                                        | **None** (no schema, table or route)             | Presentation components + `/design` demo; `contract-requests/brain.md`                       |
| 9   | Write with AI on Brain fields; brochure upload; confirm card | `POST .../brain/fields/{field}/write`, scan/confirm-card contracts, brochure signed-upload helper (A day 9) | AI job polling exists (`jobs.ts`, `use-ai-task`) | Reuse `WriteWithAiButton` + `useAiTask`; request scan/confirm and upload contracts        |
| 10  | Chat onboarding, empty dashboard            | Onboarding questions as data, `/onboarding` state APIs, dashboard summary (A day 10)           | None                                             | Request contract; presentation first                                                        |
| 11  | Contacts list/detail/timeline/consent/dupes | Contacts contracts (A day 11)                                                                  | None                                             | Request contract; presentation first                                                        |
| 12  | Import wizard; **media library full stack** | Import/export contracts; **R2 signing and key-prefix conventions** (A day 12)                  | No R2 helper, no `b-*.prisma` file yet           | Media is B's own contract (`packages/contracts/src/modules/media/`) and `b-media.prisma`; needs A's R2 conventions before the upload endpoint |
| 13  | Facebook connected-account screens          | Meta connector, OAuth callback, asset listing contracts (A day 13)                             | `CONNECTED_ACCOUNT_CHANGE` route rule exists     | Request contract; screens on mocks                                                          |
| 14  | Staging E2E, a11y/responsive pass           | Staging URLs, Clerk staging, test users, Playwright decision                                   | Blocked (Week 1 Day 7)                           | Carries the Week 1 Day 7 blocker                                                            |

Cross-cutting risks:

- A is still finishing Week 1 Day 6 (`origin/day-6-gateway`, WIP) and Day 7 (staging, OpenAPI).
  Week 2 Backend Plan says "unfinished Week 1 items are done first", so A's Brain contract
  (day 8) is likely later than B's day 8. Every Week 2 screen except the media library depends on
  an A contract.
- Day 12 is the only day where B owns the contract, the tables and the API. It is the best place to
  absorb slack if A's contracts are late.

## 3. Day 8 plan

Goal (Frontend Plan, day 8): Brain editor with sections, services, offers, audiences; "AI draft"
badges with Accept and Reject; AI drafts are visibly unaccepted until confirmed (Week 2 exit gate).

Because the Brain contract is not merged, Day 8 follows the Week 1 Day 6 precedent:
presentation components driven by callbacks and a UI view model, no invented API shape.

1. `contract-requests/brain.md` (done) and this report.
2. View model and pure helpers (`components/brain/brain-model.ts`): field and item status,
   draft counts, missing required fields; `formatMoney` in `lib/format.ts` (minor units + ISO
   currency, rule 16).
3. `BrainFieldRow`: accepted value, hand edit, pending AI draft shown **next to** the accepted value
   with Accept/Reject (reuses `AiDraftBadge`); read-only without `drafts.write`.
4. `BrainSectionCard`: one section (profile, tone, goals, brand kit, ...).
5. `BrainItemList`: services, offers, audiences; add, edit, delete, accept/reject a drafted item.
6. `BrainEditor`: section navigation, completeness summary, "Accept all" / "Reject all" drafts.
7. `/design` demo with sample data; tests for every component and helper.

Not on Day 8 (blocked on the contract): `endpoints.ts` functions, the `brain` MSW group, the
`/b/{businessId}/brain` route and the sidebar path.

### Files expected to change

New: `apps/web/docs/contract-requests/brain.md`, `apps/web/docs/week2-status.md`,
`apps/web/src/components/brain/{index.ts, brain-model.ts, brain-model.test.ts,
brain-field-row.tsx, brain-field-row.test.tsx, brain-section-card.tsx, brain-item-list.tsx,
brain-item-list.test.tsx, brain-editor.tsx, brain-editor.test.tsx}`,
`apps/web/src/components/ui/text-area-field.tsx`, `apps/web/src/app/design/brain-day8-demo.tsx`.

Changed: `apps/web/src/lib/format.ts` (+ test), `apps/web/src/components/ui/index.ts`,
`apps/web/src/app/design/page.tsx`, `apps/web/src/app/design/sample-data.ts`.

Not touched: anything outside `apps/web` (no shared contracts, schema, API or worker).
