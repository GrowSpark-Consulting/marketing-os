# D47: Suggest a segment from a sentence

**Date:** 31 Dec 2026. **Plan:** V1 3.3. **Extends:** D35 (segments), D14 (AI metering), D41 (AI pause).
**Code:** `packages/ai/src/segment-suggest.ts`, `packages/gateway/src/segments/suggest.ts`; screen
`apps/web/src/app/b/[businessId]/contacts/segments/`. **Contract:** `packages/contracts/src/shared/segments.ts`.

## Decision

1. **A sentence becomes rules, not a segment.** `POST …/contacts/segments/suggest` answers with rules that fill the builder. A person
   checks them, sees the count and saves. The endpoint writes nothing except the AI usage.
2. **A light task** (`contacts.segment_suggest`, 1 credit), for those who may create segments. The builder works without it.
3. **What the AI sees:** the sentence, today's date, and the names of the business's tags, custom fields and campaigns. Never a contact.
4. **It answers with short codes, and every one is checked.** A tag it was not given, a place the sentence does not name, or a rule the
   contract refuses makes the whole answer unusable (asked twice, then 503 `ai_answer_unusable`). A single rule is never dropped in
   silence, because the segment would then hold other people than it says.
5. **What no rule can say is listed** (`leftOut`), and the screen shows it: the segment is wider than what was asked for.

## Consequences

- At most 200 tags and the 100 newest campaigns are offered to the AI. Others are chosen by hand.
