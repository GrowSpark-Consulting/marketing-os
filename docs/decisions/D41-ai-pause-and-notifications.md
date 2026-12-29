# D41: The Owner's AI switch, and who gets which email

**Date:** 29 Dec 2026 (Week 6). **Plan:** V1 9.7, 9.8. **Extends:** D14 (AI), D16 (gateway), D39 (policy).
**Code:** `packages/ai/src/owner-pause.ts`, `packages/gateway/src/ai-pause.ts`, `notification-preferences.ts`,
`notify-failure.ts`.

## The switch

1. An Owner can stop all AI of the business (`PUT …/ai/pause`) and start it again. No new sign-in is asked: it is an emergency
   switch, and it can only make things safer or as they were. It has its own permission, `ai.pause`, which only Owners have.
2. While it is off:
   - every AI task is refused with 409 `ai_paused_by_owner`. A 4xx ends a queued job at once, so queued AI work stops and is
     not repeated later;
   - the gateway refuses whatever the AI asks for;
   - people go on, and so do our own jobs with what people approved before.
3. What goes on is data (platform setting `ai.owner_pause_keeps_running`): instant replies to new leads with an approved
   template, and automations that are already on. If the list cannot be read, nothing goes on.
4. It is separate from our own pause for everybody (`ai.paused`, when OpenAI refuses our account). `GET …/ai/pause` shows
   both. Ending one does not end the other.
5. Both clicks are logged. After it is switched on again the search memory catches up with the Business Brain.

An AI call that has already started finishes: it is paid for, and its result is a draft or waits for approval.

## Notifications

6. A broadcast that waits or is approved, and an approved plan, have types of their own (`broadcast.waiting`,
   `broadcast.approved`, `plan.approved`) instead of the general approval types. The gateway sends them.
7. `notifyFailure` tells Owners, Admins and the member who asked that a broadcast or post failed.

## Emails

8. Each member chooses their own emails per business (`notification_preferences`): "items need your approval" (default on;
   only Owners and Admins get it) and "something failed" (default off). The business setting `notifications.email_alerts:
false` still turns both off for everybody.
9. The email about a changed connected account cannot be turned off.
10. Emails only link into the app. Nothing is approved by email.
