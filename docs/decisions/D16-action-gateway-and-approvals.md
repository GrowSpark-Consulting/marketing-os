# D16: Action gateway and approval rules

> **Week 6 (D39):** who may do what at which autonomy level is now data (`action_policies`). The rules below are the floors.

**Status:** Decided, 16 Dec 2026 (day 6); confirmed in code and tests on 17 Dec. Applies to every
important action from Week 2 (both developers): sending, publishing, spending, changing something
live.

## Problem

The Week 1 plan (day 6) gives the gateway's order (permission → autonomy → limits → consent →
approval or queue → log) and the Approvals API, and D2 says Owners and Admins approve. It leaves
open: does an Owner's own action wait in the inbox, what "Manual" means for approval-class actions,
where the Autopilot limits live, how long approvals wait, and what the AI and the system may do.

## Decision

1. **One path.** Every important action is a registered action (`defineAction`: permission,
   `needsApproval`, Zod input, job, inbox description, limits, an optional extra check, expiry) and
   runs only through `gateway.execute(...)` from `@marketing-os/gateway` (CLAUDE.md rule 21).
   Drafts are not approval-class.
2. **Self-approval.** Only the AI's and Editors' approval-class actions need approval. An Owner's or
   Admin's own approval-class action runs at once and is logged `action.queued` with
   `selfApproved: true`. **Confirmation (day 29, D33):** an action with a `confirmation` (publishing a website, a domain
   going live; since week 6 a broadcast, D40) first answers 409 `confirmation_required` with a summary of exactly what happens; it runs once the request
   confirms that summary. This replaces the day 23 exception, where these two waited in the inbox also for an Owner or Admin.
3. **Autonomy levels (the AI only).**
   - Manual and Assist: every approval-class action of the AI becomes a pending approval; drafts run.
   - Autopilot: an approval-class action runs without approval only when all of its measures are
     within the business setting `gateway.autopilot_limits`
     (`{ maxSpend?: { amountMinor, currency }, maxPeopleReached?, allowLiveChanges? }`). A measure
     the setting does not cover, another currency, or no (or a malformed) setting → approval, as in
     Assist.
4. **Approval expiry.** 72 hours by default. It is data: an action may set its own
   (`expiresInHours`) and the business setting `approvals.expiry_hours` (1–720) overrides it. A
   delayed job (outbox `run_at`) marks it `expired`; approve also refuses an expired approval, so
   correctness does not depend on the job.
5. **Who decides.** Owner and Admin approve and reject (D2), checked in the API route and again in
   the approvals service. A rejection needs a note (1–1000 characters). The requester, an Owner or
   an Admin can cancel. The AI and the system never approve, reject or cancel.
6. **Approve is safe.** It checks the action again (still registered, input valid, requester still a
   member with the permission, consent, the action's own check such as the AI allowance); a failure
   is 409 `action_no_longer_allowed` and the approval stays pending (reject it with a note). Then one
   conditional update from `pending` (and before expiry) and, in the same transaction, the exact
   stored input is queued as job `action-<approvalId>`. A second click, at the same time or later,
   gets 409 `approval_not_pending` and queues nothing.
7. **The AI** must give a reason (CLAUDE.md rule 18; refused and logged otherwise), must act for a
   member (refused with no member) with that member's role, and never requests `business.owner`
   actions (connected accounts, deleting the business; CLAUDE.md rule 12).
8. **The system** (jobs, webhooks) may request approval-class actions but never runs them directly.
9. **Notifications.** A pending approval notifies every active Owner and Admin in the app and queues
   one email that only links to the inbox (business setting `notifications.email_alerts: false`
   turns the email off). The requester is told when it is approved, rejected, cancelled by someone
   else, or expires. Nothing can be approved by email.
10. **Logged.** `approval.requested`, `approval.approved`, `approval.rejected`, `approval.cancelled`,
    `approval.expired`, `action.queued` and `action.refused` (with the refusal code), each with the
    actor; refusals are logged even though the request fails.
11. **Authorize only (day 15).** `gateway.authorize(request, { onApprovalRequested })` runs the same
    checks and routing as `execute` but queues no job. On `allowed` (self-approved, or within
    Autopilot limits) the caller applies the change itself. Otherwise it creates the pending
    approval, and the hook runs in that approval's transaction (for example, to mark the task the
    approval is for; throwing rolls the approval back). An action defined with `authorizeOnly: true`
    (`scheduled_task.change`, the scheduled-task registry) is refused by `execute` and by
    `POST …/actions` (`unknown_action`), so it can only be requested through its own routes; on
    approve, its job applies the change.

## Where

- `packages/gateway`: `actions.ts` (registry), `policy.ts` (rules 2, 3, 7, 8), `gateway.ts`,
  `approvals.ts`, `notifications.ts`, `jobs/` (expiry, email alert, the fake broadcast),
  `settings.ts`, `scheduled-tasks/` (day 15: the task registry and its `scheduled_task.change`
  action).
- Contracts: `packages/contracts/src/shared/approvals.ts`, `actions.ts`, `notifications.ts`.
- Tests: `packages/gateway/src/gateway.integration.test.ts`,
  `apps/api/src/routes/approvals.integration.test.ts`.

## Consequences

- Week 2 modules register their actions in the gateway's registry instead of queueing jobs directly.
- The consent hook allows everything until contacts arrive (Week 2); it must then refuse messages to
  contacts without consent.
- The approval email is one per approval; a digest of several is for later.
