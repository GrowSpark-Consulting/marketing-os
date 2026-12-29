# D34: Where contacts come from: one entry per channel, touches and attribution

Status: accepted, 28 Dec 2026 (days 30 and 31, Developer A). Sources: V1 plan 3.6, 9.1; D19, D24, D33.
How to call it: `docs/api/week-5-contract-answers.md`.

## One entry for every channel

`contacts.fromChannel(ctx, { channel, identifiers, name, city, consents, source, touch }, { inTransaction })` in `@marketing-os/gateway`, for
the WhatsApp inbox, email and people a module adds by hand. Meta leads, website forms and imports keep their own entry points. All of
them end in `packages/core/src/contact-match.ts` (D19, day 17), so matching, filling empty fields, duplicate flags and Lost → New are the same.

- **Writing to the business is not consent to marketing.** Nothing is inferred from the channel. Consent is recorded only when the module
  passes it with the exact wording. In the API such a record shows `source: manual`, with the channel in `via`.
- **No `lead.received`:** that event starts the instant reply, and this person is already in a conversation.
- **A repeat** (same `touch.ref` for the same source) returns the first contact and writes nothing.
- **WhatsApp numbers** come without `+`. They are read as complete international numbers, never as local ones.

## Touches

`contact_touches`: each time a person reaches the business, or is added to it, one row, in the same shape for every source: source, `ref`
(what happened), time, our campaign and ad, Meta's IDs, UTM.

- **Append-only,** in the tenant client and by a trigger. Only the contact's erase removes it.
- **A contact cannot be written without one:** `findOrCreateContact` requires a touch.
- **The contact keeps its first and last touch,** by the time it happened, not the time it arrived: a late webhook does not become the last touch.
- **An import is a touch, never a lead** (D24). It can be a contact's last touch. It does not count as activity of the person.
- **A customer keeps the two touches it had when it became one.** Later touches do not move the credit for a sale. Its value counts for both
  the first and the last touch: two views of the same money, never added together. The Week 8 dashboard reads these.
- **Backfill** in the migration: from the stored Meta leads, website leads and imports; for the others from how the contact was added.

The trigger also keeps `last_activity_at`, `whatsapp_consent` and `email_consent` on the contact, so segments (D35) need no look-up per
contact. The consent records stay the truth: sending always checks them.
