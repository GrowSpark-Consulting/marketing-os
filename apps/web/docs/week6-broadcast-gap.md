# Broadcasts in the web app: what is not built yet (Week 6)

From: Developer B (web) · Status: **open**, 30 Dec 2026 · Contract: `docs/api/week-6-contract-answers.md`, section 4

The API registers `whatsapp.broadcast` and `email.broadcast`, but there is no broadcast module yet: no routes, no web
page and no mock. Until a module is connected, the two actions answer 503. So the contract change of 30 December
(an Owner or Admin confirms a summary first) has no screen to go into, and none was made for it.

## What the screen has to do

1. An Owner's or Admin's first request answers 409 with `details.reason === 'confirmation_required'`. Parse
   `details.summary` with `broadcastSummarySchema` from `@marketing-os/contracts`.
2. Show the segment name, the number of recipients, the channel, the estimated cost (`null`: sending costs nothing)
   and the send time in the business's timezone (`null`: right away).
3. On "Send", repeat the same request with `confirm: true` and `summaryVersion: summary.version`.
4. Another 409 `confirmation_required` means that something changed: show the new summary and ask again. Never
   confirm it for the person.
5. An Editor's and the AI's request answers `pending_approval`. Show that it waits in the Approvals inbox, not a
   dialog.

## What the module has to supply

- `facts` returns `cost` and `sendAt`. Set `notReadyReason` when the cost cannot be estimated; `cost: null` only means
  that sending costs nothing.
- The same broadcast must give the same numbers, or the person has to confirm again.

## What is there already

`describeError` shows the API's own sentence for 409 `not_ready`. For `confirmation_required` it has no text on
purpose: the screen handles that answer before it becomes an error message.
