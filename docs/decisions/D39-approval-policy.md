# D39: The approval policy is a table

**Date:** 29 Dec 2026 (Week 6). **Plan:** V1 9.7. **Extends:** D16 (gateway), D27 (ad guardrails), D33 (websites).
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
| Budget of a running campaign                                                | runs                        | within limits | approval   | approval   | within limits |
| Pause a campaign                                                            | runs                        | runs          | approval   | approval   | approval      |
| Resume, try again, delete one that never ran                                | runs                        | runs          | approval   | approval   | within limits |
| Broadcast to a segment                                                      | runs                        | within limits | approval   | approval   | within limits |
| Website or web address live                                                 | runs after confirming       | approval      | approval   | approval   | approval      |
| Monthly content plan or blog plan                                           | runs                        | approval      | approval   | approval   | approval      |
| Change a published post                                                     | runs                        | approval      | approval   | approval   | within limits |
| Switch on or change an automation                                           | runs                        | approval      | approval   | approval   | within limits |
| Post or blog of an approved plan, automation that is on, instant lead reply | runs                        | runs          | approval   | runs       | runs          |
| Connect or change an account, delete the business                           | Owner only, signed in again | never         | never      | never      | never         |
| Drafts, reports, suggestions                                                | runs                        | runs          | runs       | runs       | runs          |

"Pause all campaigns" is for Owners and Admins; an Editor cannot.

## A business's own limits

`GET` and `PATCH …/autonomy`; Owners and Admins change them, every change is logged (`autonomy.changed`).

| Limit                                  | Default              | For                     |
| -------------------------------------- | -------------------- | ----------------------- |
| Budget change in one day               | ₹2,000               | Editor, AI on Autopilot |
| People in a broadcast                  | off: every one waits | Editor                  |
| Autopilot: spend, people, live changes | off                  | AI                      |
| How long a request waits               | 72 hours             | everyone                |

The daily amount works together with the 20 % of D27:

- An Editor may raise a budget by up to the amount in a day, whatever the percentage. Above it, it waits.
- An Editor's cut waits only when it is past both the amount and the percentage.
- The AI must stay within both.
- With the amount switched off, or an ad account in another currency, only the percentage counts.

## Consequences

- **This changes D27:** a raise of more than 20 % but at most ₹2,000 a day no longer waits for approval. Small budgets hit
  20 % with every sensible change.
- A business cannot change the rules themselves, only its limits and its autonomy level.
