# D39: The approval policy is a table

**Date:** 29 Dec 2026 (Week 6); budgets and broadcasts decided again on 30 Dec 2026. **Plan:** V1 9.7. **Extends:** D16 (gateway), D27 (ad guardrails), D33 (websites).
**Code:** `packages/gateway/src/policy-table.ts`, `policy.ts`, `autonomy.ts`; contract `shared/approval-policy.ts`.

## Decision

1. `action_policies` (global, filled by a migration) has one row per kind of action. A row says, for each autonomy level and
   each actor (Owner, Admin, Editor, AI, system): `runs`, `confirm`, `within_limits`, `approval` or `never`. It is the same
   for every business. Changing a rule is a data change, not a code change.
2. A few things are fixed in code, so that a wrong row cannot open them:
   - the role must have the action's permission (D2), and account changes and deletion need a recent sign-in;
   - the AI never does an Owner-only action;
   - an approval-class action of the AI waits on Manual and Assist, and on Autopilot runs only within the limits;
   - a website or web address the AI wants to publish always waits;
   - the ad account's monthly limit (D27) refuses whoever asks.
3. An action with no row, or with one that cannot be read, follows its own class: approval-class actions wait for everyone
   below Admin. A new action in the API without a matching row fails a test.
4. The policy is read again when somebody approves. If the person who asked may no longer do it, it does not run.

## The rules in words

| Action                                                                      | Owner, Admin                | Editor        | AI: Manual | AI: Assist | AI: Autopilot |
| --------------------------------------------------------------------------- | --------------------------- | ------------- | ---------- | ---------- | ------------- |
| New ad campaign or boosted post                                             | runs                        | approval      | approval   | approval   | within limits |
| Raise the budget of a running campaign                                      | runs                        | within limits | approval   | approval   | within limits |
| Lower the budget of a running campaign                                      | runs                        | runs          | approval   | approval   | within limits |
| Pause a campaign                                                            | runs                        | runs          | approval   | approval   | approval      |
| Resume, try again, delete one that never ran                                | runs                        | runs          | approval   | approval   | within limits |
| Start again after an Owner or Admin stopped the planned start (D48)         | runs                        | never         | never      | never      | never         |
| Broadcast to a segment (WhatsApp, email)                                    | runs after confirming       | approval      | approval   | approval   | within limits |
| Website or web address live                                                 | runs after confirming       | approval      | approval   | approval   | approval      |
| Monthly content plan or blog plan                                           | runs                        | approval      | approval   | approval   | approval      |
| Change a published post                                                     | runs                        | approval      | approval   | approval   | within limits |
| Switch on or change an automation                                           | runs                        | approval      | approval   | approval   | within limits |
| Post or blog of an approved plan, automation that is on, instant lead reply | runs                        | runs          | approval   | runs       | runs          |
| Connect or change an account, delete the business                           | Owner only, signed in again | never         | never      | never      | never         |
| Drafts, reports, suggestions                                                | runs                        | runs          | runs       | runs       | runs          |

"Pause all campaigns" is for Owners and Admins; an Editor cannot. Everything that runs is logged with who did it.

**Runs after confirming:** the first call answers 409 `confirmation_required` with a summary, and it runs only with `confirm: true` and
the `summaryVersion` of that summary (the flow of D33). For a broadcast the summary is in D40.

## A business's own limits

`GET` and `PATCH …/autonomy`; Owners and Admins change them, every change is logged (`autonomy.changed`).

| Limit                                  | Setting                                 | Default  | For                     |
| -------------------------------------- | --------------------------------------- | -------- | ----------------------- |
| Budget raised in one day, by amount    | `gateway.approval_limits`               | ₹2,000   | Editor, AI on Autopilot |
| Budget raised in one day, by per cent  | `ads.daily_budget_change_limit_percent` | 20 %     | Editor, AI on Autopilot |
| Autopilot: spend, people, live changes | `gateway.autopilot_limits`              | off      | AI                      |
| How long a request waits               | `approvals.expiry_hours`                | 72 hours | everyone                |

### Budgets (30 Dec 2026)

- **A raise** needs no approval only when it is within **both** 20 % **and** ₹2,000 a day. Above either one, it waits.
- **A cut by a person** (Owner, Admin or Editor) never needs approval, however large. It is always logged.
- **The AI:** on Manual and Assist a raise and a cut both wait. On Autopilot both must stay within the two numbers above and
  within the Autopilot limits.
- **Owners and Admins** change a budget directly. The ad account's monthly limit (D27) still refuses a raise, whoever asks.
- Raises are measured from the budget at the start of the ad account's day (D27), so several small ones add up. Raising a budget
  back to what it was that morning is therefore not a raise.
- With the amount switched off, or an ad account in another currency, only the percentage counts.

## Consequences

- With small budgets the 20 % decides (₹500 a day may become ₹600), with budgets above ₹10,000 a day the ₹2,000 does.
- This replaces two rules of 29 Dec: an Editor could raise a budget by up to ₹2,000 whatever the percentage, and an Editor's
  large cut waited. It also removes the limit "people in a broadcast" (`broadcastPeople`): an Editor's broadcast always waits.
- A business cannot change the rules themselves, only its limits and its autonomy level.
