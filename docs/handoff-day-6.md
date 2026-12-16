# Day 6 hand-off (16 Dec 2026), branch `day-6-gateway`

Stopped at a clean point after Group B's code. All of Group B's code is written and wired. Group C
(tests, docs, PR) has not started. No PR is open.

Commits on the branch:

- `feat(activity): … (day 6, group A)`: Group A, complete.
- `wip(gateway): …`: Group B code, wired. Its own tests come in Group C.

## Status by group

### Group A: activity log (done)

- `activity_log` table (append-only): a trigger blocks UPDATE, DELETE and TRUNCATE. CHECKs: an AI
  entry needs a reason; the action format; entity type and ID come together.
- The tenant client refuses changing operations on `ActivityLog` (`APPEND_ONLY_MODELS`).
- `recordActivity(action, entity, reason, metadata, tx?)` in packages/core.
- Entries written so far: business created and updated; member invited, role changed, removed;
  invitation accepted and revoked; vault changes (plus the Owners' email alert through the outbox);
  AI allowance 80% and 100%; AI paused and resumed.
- `GET …/activity` with filters and cursor paging. Contract: `shared/activity.ts`.

### Group B: gateway, approvals, notifications, idempotency (code done, tests still to write)

- **Migration** `20261216144303_day6_approvals_notifications_idempotency`. It is applied locally,
  not yet in CI.
  - New tables: `approvals`, `notifications` (composite FK to membership), `idempotency_keys`
    (per business), `user_idempotency_keys` (global, D15).
  - New column: `outbox_events.run_at`, for delayed jobs.
  - Hand-written CHECKs: an AI request needs a reason; the decision fields match the status; a
    rejection needs a note; links stay inside the app.
- **packages/gateway**
  - `actions.ts`: `defineAction` and the registry.
  - `policy.ts`: permission → autonomy → limits → consent hook (a no-op for now).
  - `gateway.ts`: `execute` either queues the job through the outbox and logs `action.queued`, or
    creates a pending approval. A pending approval notifies Owners and Admins, schedules the expiry
    job and queues the `approvals_pending` email. Refusals are logged as `action.refused`.
  - `approvals.ts`: list (pending first), get, approve, reject, cancel.
    - Approve checks the action again, then does a conditional update from `pending` and queues the
      stored payload as job `action-<approvalId>`, all in one transaction.
    - A double click gets 409 `approval_not_pending`.
  - `notifications.ts`: write and read notifications.
  - Jobs:
    - `test.broadcast`: the fake send.
    - `approvals.expire`: a delayed job through `run_at`.
    - `email.alert`: gained the `approvals_pending` type, which links to the app only.
  - The AI event recorder now notifies Owners and Admins: at 80% and 100% of the allowance
    (deduplicated per month) and when AI is paused.
  - Registered actions: `test.ai_generation` and `test.broadcast` (`test-actions.ts`).
- **packages/queue**
  - `enqueueInTransaction(…, { jobId?, runAt? })`.
  - The relay passes BullMQ `delay`.
  - `deliverOutbox` skips rows that are not due yet.
- **packages/db**: idempotency stores (`idempotency.ts`) and `database.userIdempotency`.
- **apps/api**
  - Idempotency middleware (`middleware/idempotency.ts`). It applies to:
    - POST /businesses, POST /invitations/accept (user store);
    - invitations, ai/test, actions, approve, reject and cancel (routes marked `idempotent: true`).
  - New routes in `routes/approvals.ts`: actions, approvals and notifications.
  - POST /ai/test now goes through the gateway.
  - GET /jobs/{id} shows `queued` for a job still in the outbox.
  - The harness delivers the new jobs in-process.
- **apps/worker**: registers `test.broadcast` and `approvals.expire`.
- **Contracts** (`packages/contracts/src/shared/`): `approvals.ts`, `notifications.ts`,
  `actions.ts`, `idempotency.ts`.
- `docs/global-tables.md` lists `user_idempotency_keys`, and the guard test is updated to match.

### Group C: not started

See "Next steps".

## Checks at the stop

Run on the final code:

- Lint passes. Five errors in the new code were fixed.
- Type-check passes for every package, apps/web included.
- Tests pass:

  | Package   | Result                |
  | --------- | --------------------- |
  | contracts | 19 passed             |
  | db        | 239 passed            |
  | queue     | 33 passed             |
  | gateway   | 3 passed              |
  | worker    | 6 passed              |
  | api       | 243 passed, 2 skipped |

- Not run at the stop: `apps/web` tests and the full `pnpm check`.

## Decisions made today (to record in Group C)

- **D15, idempotency.** Business routes keep keys in `idempotency_keys`, which belongs to the
  business. User-level routes (create business, accept invitation) use the new global table
  `user_idempotency_keys`, keyed by user ID.
  - Only 2xx responses are stored, for 24 hours.
  - The same key with a different request gets 409 `idempotency_key_reused`.
  - The same key while the first request is still running gets 409
    `idempotency_request_in_progress`.
- **Self-approval.** Only AI actions and Editors' actions need approval. An Owner's or Admin's own
  approval-class action runs directly and is logged with `selfApproved: true`.
- **Manual mode.** The AI's non-draft (approval-class) actions become approvals. In Autopilot they
  run only within the business setting `gateway.autopilot_limits`; when it is not set, Autopilot
  behaves like Assist.
- **Approval expiry.** 72 hours by default. It is data: each action can set its own, and the
  business setting `approvals.expiry_hours` (1–720) overrides it.
- **Also in the code, to confirm in D16:**
  - The AI never approves, rejects or cancels, and never requests `business.owner` actions.
  - The system actor may request approval-class actions but never runs them directly.
  - The AI must act for a member; with no member it is refused.

## Error-code check (done, committed in Group A)

AI_ALLOWANCE_REACHED and AI_CONFIRM_REQUIRED were already in CLAUDE.md, `ERROR_CODES` in the
contracts, the Week 1 plan and the Dev A plan. D14 only mentioned them in passing. I kept them as
codes and recorded them properly in D14 ("Error codes"): 402 and 428.

- AI paused is 503 `SERVICE_UNAVAILABLE` with `details.reason: ai_paused`.
- The AI rate limit is 429 `RATE_LIMITED` with `details.reason: ai_user_rate_limit`.
- D9 has a note pointing to D14. `api.test.ts` pins the ten codes.

## Review of Dev B's PRs #6–#15 (done; no code changed)

All ten were merged with green CI but with **no reviews**.

- **Must fix:** none in code.
  - Process note: #14 and #15 changed root config (`.gitignore`) and #13 changed a shared doc
    without Dev A's review (CLAUDE.md: root config and CI need both developers' review).
  - #14 committed `docs/…Frontend Plan….pdf` and `apps/web/AGENTS.md`; #15 removed them. The PDF is
    still in git history. It holds no secrets.
- **Fine:**
  - Clerk is used only for sign-in, session and re-verification.
  - The business ID comes from the URL (`/b/[businessId]`).
  - Responses are validated with the contract schemas, which are imported, not copied.
  - The MSW mocks are off in production, and `credentials: 'omit'` is set.
  - An Idempotency-Key is sent on create business, create invitation and accept invitation.
  - No secrets were found in the history.
- **Suggestions:**
  - Replace display-only copies of contract types with the contracts that now exist: the
    allowance levels, `AiUsage`, `HeavyTaskEstimate`, and the planned approval, notification and
    activity item types.
  - The invitation token sits briefly in `sessionStorage`. That is acceptable, but note the XSS
    exposure.
  - `CONFLICT_MESSAGES` and `FORBIDDEN_MESSAGES` are typed over `CONFLICT_REASONS` and
    `FORBIDDEN_REASONS`. Dev A therefore added the new reasons as **separate** enums
    (`APPROVAL_CONFLICT_REASONS`, `IDEMPOTENCY_CONFLICT_REASONS`) so web keeps compiling. Web should
    handle unknown reasons generically.

## Dev B's Day 6 contract request

Request file: `apps/web/docs/contract-requests/approvals-notifications-activity.md`.

**Status:** the contracts are written but not merged yet; they will be with tomorrow's PR. The
answers below match the code; forward them once the PR is up.

**Approvals**

1. Paths:
   - `GET …/approvals`
   - `GET …/approvals/{approvalId}`
   - `POST …/approvals/{approvalId}/approve`, `/reject` and `/cancel`
2. Schemas: `approvalSchema` and `approvalListSchema` in `shared/approvals.ts`. The stored action
   payload is never returned.
3. Statuses: pending, approved, rejected, expired, cancelled.
4. Reject needs a note of 1–1000 characters (trimmed). Approve takes an optional note.
5. Cursor paging. Without `status`, pending items come first, then the rest, each newest first.
   `?status=` filters to one status. The cursor is opaque.
6. `Idempotency-Key` is accepted on approve, reject and cancel. A replay returns the first answer
   with `Idempotent-Replayed: true`. A double click without a key gets 409 `approval_not_pending`.
7. Every member sees approvals. Owner and Admin approve and reject. The requester, an Owner or an
   Admin can cancel. Another business gets 404.
8. Errors and their `details`:
   - 400 `VALIDATION_ERROR`.
   - 403 `FORBIDDEN` with `reason: role_not_allowed`.
   - 404 `NOT_FOUND`.
   - 409 `CONFLICT` with `{ reason: approval_not_pending | approval_expired |
action_no_longer_allowed, status }`.
   - 429 `RATE_LIMITED` and 503 `SERVICE_UNAVAILABLE`.

**Notifications**

9. Paths:
   - `GET …/notifications?unread=true`
   - `GET …/notifications/unread-count`
   - `POST …/notifications/{id}/read`
   - `POST …/notifications/read-all`
10. The unread count has its own endpoint. Poll it; there is no push.
11. Schema: `notificationSchema`, with `link` as an in-app path and `readAt` null while unread.
    Types: `approval.requested`, `approval.decided`, `ai.allowance_warning`,
    `ai.allowance_reached`, `ai.paused`. Show unknown types generically.
12. Both mark one and mark all exist. They are naturally repeatable, so no key is needed. Both
    answer 204.
13. Cursor paging, plus `unread=true`.
14. Scope is one member of one business, so (user, business). Errors: 400, 401, 404 (someone
    else's notification or another business), 429, 503. The linked item may have changed since;
    show its current state.

**Activity** (merged with Group A's contract)

15. `GET …/activity`.
16. Each entry has:
    - `id`
    - `actor { type, userId, name }`
    - `action`
    - `entity { type, id }` or null; there is no label, so use `metadata`
    - `reason`, always present for the AI
    - `metadata`, `requestId`, `createdAt`
17. Filters: `actorType`, `action`, `entityType`, `entityId` (needs `entityType`), `from` and `to`.
18. Standard cursor paging: `{ data, nextCursor }`.
19. All times are UTC ISO strings. `from` is inclusive and `to` exclusive. Convert the business's
    local dates to UTC on the client.
20. Every role can see it. Errors: 400, 401, 404, 503; never 403.

## Known problems and open items

- **No tests yet for the Group B behaviour.** This is Group C's work. Existing tests still pass,
  including the API isolation suite, which already walks the new routes with random IDs.
- POST /ai/test now writes to the outbox instead of queueing directly, so the job reaches BullMQ
  within a second or two. GET /jobs covers the gap by showing `queued`.
- The `approvals_pending` email goes out once per approval. Combining several into one digest is
  for later.
- AI paused notifies only the business whose AI call caused the pause.
- No clean-up job yet for expired idempotency keys. This waits for Week 2's scheduled tasks.
- The delayed expiry job relies on Redis keeping delayed jobs. Approve also refuses expired
  approvals, so correctness does not depend on the job.
- The hard-delete path for `activity_log` (CLAUDE.md rule 19) is not designed yet. The trigger
  blocks DELETE, so it will need a controlled bypass, to decide with the hard-delete job.

## Next steps for tomorrow (Group C, then the PR)

1. Write `packages/gateway/src/gateway.integration.test.ts` covering:
   - an Editor's `test.broadcast` → pending approval, Owners and Admins notified, expiry and email
     rows in the outbox;
   - an Admin approves → the job runs exactly once, even with two approve clicks (sequential and
     with `Promise.all`);
   - a Viewer cannot approve;
   - an AI action without a reason → refused and logged;
   - Manual, Assist and Autopilot, with and without limits;
   - an Owner's self-approved run;
   - approve after expiry → 409 and the approval becomes expired; the expiry job;
   - reject without a note → 400; cancel rules;
   - every step appears in the activity log.
2. Write API tests (`apps/api/src/routes/approvals.integration.test.ts`):
   - each new route: success, invalid input, wrong role, another business;
   - notifications: list, unread count, mark one and all, someone else's notification → 404;
   - idempotency: replay with the header, same key with a different body → 409, an error response
     not stored, the user store on POST /businesses.
3. In the isolation suite, add `rowsOfB.approvalId` and `rowsOfB.notificationId`.
4. Write a DB test: `approvals` CHECK constraints, and the idempotency stores (claim, replay,
   mismatch, lock takeover, expiry).
5. Write a queue test: an outbox row with `runAt` becomes a delayed BullMQ job.
6. Update the docs:
   - D15 (idempotency, global table) and D16 (gateway and approval rules above);
   - the decisions README;
   - `docs/week-1-summary.md`, Day 6 section;
   - CLAUDE.md: add `packages/gateway` to the Dev A list in "Repository and ownership".
7. Run `pnpm check`, then commit `test(gateway): … (day 6, group C)` and push.
8. Open ONE PR with gh, wait for CI and fix any failures. Then send the final report.
