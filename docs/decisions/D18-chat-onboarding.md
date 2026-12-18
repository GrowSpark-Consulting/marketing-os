# D18: Chat onboarding, website scan and the empty dashboard

**Status:** Decided, 18 Dec 2026 (Week 2, day 8), except the question wording, chip lists and budget
ranges, which are **draft wording until Raja confirms** (data in the contract: changing them needs no
code). This is the Week 2 Backend Plan's decision "D9" (chat decided by Raja on 14 Dec; V1 plan 3.8).

**Contract:** `packages/contracts/src/shared/onboarding.ts`, `dashboard.ts`, `brain-sources.ts`.

## Decision

1. **Onboarding is a scripted chat, not a form wizard.** One question at a time; the questions are
   data (`ONBOARDING_QUESTIONS`: id, kind, prompt, short label, Brain field, required, options,
   limits, suggestions). Kinds: `plain`, `url`, `choice` (chips, one or several), `describing` (3–4
   suggestions).
2. **Order** (the Week 2 plan's D9 order, plus city, "what makes you different" and phone from V1
   plan 3.8, about 12–14 questions): business name → website (scan starts) → Instagram (only when
   the website was skipped) → industry → city → description → what you sell → what makes you
   different → customers → areas served → main goal → tone → languages → monthly ad budget → phone →
   summary card → finish → connect accounts (optional) → dashboard. The confirm card appears when
   the scan is ready.
3. **Progress lives on the server.** Each answer is saved into the Brain as accepted at once; answer,
   skip and back return the new state. Required to finish: business name, industry, description,
   main goal (409 `required_missing`). Finish does not need the scan card confirmed. After finish,
   answers are edited in the Business Brain.
4. **AI in three places only** (suggestions, website scan, one follow-up per describing question).
   Suggestions are synchronous and fall back to the industry starter pack when AI is down, the
   allowance is reached or the user is rate-limited. Onboarding never shows a cost notice and never
   returns `AI_CONFIRM_REQUIRED` or `AI_ALLOWANCE_REACHED`; the work is still counted in credits.
   Tasks: `onboarding.suggest` (light), `brain.scan` (medium), `brain.extract` (brochure, medium).
5. **Website scan:** started by the website answer; a new URL cancels the running scan. State in the
   onboarding response (no percentage); card from `GET …/onboarding/scan`; confirm saves ticked or
   edited items as accepted. A failed scan can be retried, at most 3 scans per onboarding.
6. **Roles:** answering, skipping, finishing and confirming need `drafts.write` (Owner, Admin,
   Editor); every member can read. Viewers see the dashboard, not the chat.
7. **Empty dashboard:** `GET …/dashboard/summary` returns zeros (money in the business currency),
   `hasActivity: false`, and ordered next steps, each with the permission it needs.

## Open (product, Raja)

- Wording of every question, the chip options (industry, goal, tone, languages, areas served) and the
  budget ranges (INR labels for V1).
