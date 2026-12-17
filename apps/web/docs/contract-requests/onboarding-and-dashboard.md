# Contract request: chat onboarding, website scan state and the empty dashboard (Week 2, day 10)

From: Developer B (web) · To: Developer A (contracts and API) · Status: **open**, 17 Dec 2026

The Week 2 Frontend Plan (day 10) needs the chat onboarding screen, "Reading your website…" inside
the chat, the confirm card, and the empty dashboard with the "next steps" checklist.

On `main` (cbcebdf) there is no onboarding, question-list, scan or dashboard-summary contract in
`packages/contracts/src/shared/`, no matching route in `apps/api` and no `onboarding_progress`
table. The only related shared type is the job state enum (`JOB_STATES` in `shared/ai.ts`), which
the scan status component uses. The day 9 questions (`brain-ai-and-brochure.md`, items 15–23,
confirm card) and the Brain contract (`brain.md`) are still open.

Until these land, the web app builds **callback-driven components only**
(`apps/web/src/components/onboarding/`): no endpoint function, no MSW handler, no route. Props are
UI types; one adapter per contract will map the official shapes to them.

**Nothing below is a committed API shape.** Names come from the Week 2 Backend Plan (day 10) and
are **pending Dev A confirmation**.

---

## Product (Raja)

1. **Question list and order (D9).** The Week 2 Backend Plan's D9 recommendation gives the order:
   business name → website link (scan runs while the chat continues) → confirm card → industry →
   how you describe your business → what you sell → who your customers are and areas served → main
   goal → tone and languages → monthly ad budget → summary card → connect accounts (optional) →
   dashboard. Is D9 decided? It is not in `docs/decisions/` yet, and the Frontend Plan lists
   "Onboarding question list and order (D9)" from Raja by day 11. _Pending._
2. **Questions in the plan but not in the D9 order.** V1 plan 3.8 and day 10 also name phone, city
   (plain) and "what makes you different" (describing). Are they asked, and where? _Pending._
3. **Wording, chips and budget ranges.** The exact question text, the chip options (industry,
   goal, tone, languages, areas served) and the budget ranges. The `/design` demo uses
   placeholders. _Pending._

## Onboarding state (GET …/onboarding)

4. **Question data.** The plan keeps questions as data in `packages/contracts` (id, text, type, Brain
   field, required, suggestion source). Shape? The UI needs: `id`, prompt text, short label (for the
   summary card), `kind` (`plain` | `url` | `choice` | `describing`), `required`, `multiple` (choice),
   `options` (`{ value, label }[]`), optional `maxLength`, placeholder and skip text. Is the website
   link its own kind (URL validation), or plain? _Pending._
5. **Response.** Current question ID (null when all are done), answers so far (value and how it was
   given: typed, chip, suggestion, suggestion edited), skipped question IDs, progress (`done`,
   `total`), finished flag, and the scan's state. Is `total` fixed, or does it change when the
   Instagram question is added? _Pending._
6. **Conditional questions.** "No website: ask for the Instagram link." Is the Instagram question in
   the list only after the website is skipped (the server returns it as the current question), or
   always in the list and skipped automatically when a website was given? _Pending._
7. **Resume.** After finish, does GET …/onboarding still return the answers (for a "finished" view),
   or 404/409? Where does the web app send a user who has not finished (redirect from
   `/b/{id}` to the onboarding route)? _Pending._

## Answer, skip, back, finish

8. **POST …/onboarding/answers.** Body `{ questionId, value, source }`: is `value` a string for
   plain/url/describing and `string[]` for multi-choice? Is the URL normalised by the server (the
   web app adds `https://` when missing)? Response: the new onboarding state (so the client does not
   re-fetch), or 204? _Pending._
9. **Validation errors.** `VALIDATION_ERROR` `details` keyed by field? Codes for a value not in the
   options and for an unreachable website (or does the scan report that)? _Pending._
10. **Idempotency.** `Idempotency-Key` on answers, skip and finish (double click, retry after a
    network error)? What does a second finish return? _Pending._
11. **POST …/onboarding/skip.** Refused for required questions with which code? _Pending._
12. **POST …/onboarding/back.** Body `{ questionId }`: does it make that question current and keep
    the later answers? After the edited answer, does the server go to the next unanswered question
    or back to where the user was? _Pending._
13. **AI follow-up.** "One follow-up question when a describing answer is too vague." Is it returned
    in the answer response (`followUp: string`) with the same question kept current, or as a
    separate question? Is the first answer saved before the follow-up? _Pending._
14. **POST …/onboarding/finish.** Refused with which code when a required question is missing
    (business name, industry, description, main goal)? Does it need the confirm card to be
    confirmed or dismissed first? _Pending._
15. **Role.** Who may answer, skip and finish: `drafts.write` (Owner, Admin, Editor), or Owner and
    Admin only? The web app currently lets Owner, Admin and Editor answer and shows the chat
    read-only to Viewers. _Pending._

## Suggestions (GET …/onboarding/suggestions/{questionId})

16. **Response.** `{ items: string[] }` (3–4)? Does the response say whether they came from the AI or
    the starter pack (the screen does not need it; analytics might)? _Pending._
17. **Timing.** Synchronous (light AI task, the request waits), or a job to poll? Any rate limit the
    UI should respect? _Pending._
18. **Never a cost notice in onboarding.** Confirm that `AI_CONFIRM_REQUIRED` and the allowance
    errors never reach this route (it falls back to the starter pack). _Pending._

## Website scan

19. **Start.** Does answering the website question start the scan by itself, or is there a separate
    call? _Pending._
20. **State.** Where does the client read the scan state: inside GET …/onboarding, GET
    …/onboarding/scan, or a job ID polled with GET …/jobs/{jobId}? Which `JOB_STATES` does it report
    (`queued`, `running`, `retrying`, `completed`, `failed`)? The UI shows no percentage and no
    time estimate. _Pending._
21. **Failure.** A `failureCode` the UI can turn into plain words (site unreachable, blocked by
    robots.txt, private address refused, too large, timeout)? _Pending._
22. **Retry.** Can a failed scan be run again (which call, and is it limited)? The web app shows Try
    again only when the server says retry is allowed. _Pending._
23. **Editing the website answer.** Does a new website URL cancel the running scan and start a new
    one, and does the confirm card for the old one disappear? _Pending._
24. **Confirm card while the chat continues.** Found values may target fields the user has already
    answered in the chat (business name, description). The web app shows such items with the
    accepted value beside them and leaves them unticked (`FoundItem.accepted`). Does the scan
    response include the currently accepted value per item, or should the client read the Brain?
    (Day 9 item 21.) _Pending._

## Empty dashboard (GET …/dashboard/summary)

25. **Next steps.** Item shape: `id`, label, optional description, `done`, and where it leads (a
    route key the web app maps to a path, or a path)? Which items exist (each skipped question,
    connect Facebook, first campaign, …) and in which order? _Pending._
26. **Zeros.** The plan says the summary "returns zeros". The web app does not draw metric tiles
    for a new business (nothing has run). Which fields are in the response, so the adapter can
    ignore them safely? _Pending._
27. **Role.** Can Viewers read the summary (yes, "see everything")? Are next-step links shown to
    Editors for steps they cannot do (connect accounts is Owner only)? A per-item permission would
    let the UI hide those. _Pending._

---

## What the web app will do once these land

- Add the functions to `apps/web/src/lib/api/endpoints.ts`, parsed with the official schemas, and an
  MSW group whose fixtures are parsed with those schemas.
- One adapter from the onboarding response to `OnboardingChat` props (questions, answers, current
  question, progress, follow-up) and one from the scan response to `WebsiteScanStatus` and
  `FoundItemsCard`.
- A route for the chat onboarding (and the redirect for unfinished businesses), and the empty
  dashboard on `/b/{businessId}` from GET …/dashboard/summary.
