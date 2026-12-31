# D48: Who may start a campaign again after its planned start was stopped

**Date:** 31 Dec 2026. **Status:** decided and built. **Raja to confirm.** **Extends:** D31 (campaigns on hold), D39 (approval policy).
**Code:** `packages/gateway/src/meta/campaign-schedule.ts`, `pause-hold.ts`, `scheduled-tasks/`; policy row
`meta.campaign.restart_stopped`.

## Problem

An Owner paused a campaign's planned start in Scheduled Tasks. An Editor could press Resume, and the money was spent after all.

## Decision

1. **An Owner or Admin who pauses or cancels a start still to come puts the campaign on hold**, in the same transaction, with who and
   when. It is the hold of "Pause all" (D31): retry, resume and run now by an Editor, everything the AI asks for, and requests made
   before the hold answer 409 `campaign_on_hold`.
2. **Only an Owner or Admin starts it again:** by resuming the campaign, or for a paused start also with Resume or Run now in
   Scheduled Tasks. That lifts the hold. The monthly spend limit is checked first.
3. **Stopped by an Editor, nothing changes:** an Editor may resume it. When an Owner or Admin then cancels it, it is on hold.
4. A hold that is there is never replaced. After "Pause all" the way back stays the campaign itself (D31).
5. The rule is a row of the policy table (Owner and Admin run it, everybody else never), with the role checked in the code as well.

## Consequences

- The database names the hold `start_stopped`. **The API sends `pause_all` with its own reason text for now**, because Developer B's code
  lists every kind. Once she has added `start_stopped`, it goes into the contract and `SENT_AS` in `pause-hold.ts` is removed.
- Starts that were stopped before this change are not on hold.
