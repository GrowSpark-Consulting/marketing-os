# D35: Segments and their recipients

Status: accepted, 28 Dec 2026 (day 32, Developer A). Sources: V1 plan 3.3, 9.6, 9.7; D16, D19, D34.
Contract: `packages/contracts/src/shared/segments.ts`. How to send to one: `docs/api/week-5-contract-answers.md`.

## Rules are data

- A group (`all` or `any`) of rules; one of its items may be one more group. No deeper. At most 50 rules, 100 segments per business.
- A fixed list of fields and operators, checked with Zod on every write and read. The compiler (`packages/gateway/src/segments/compile.ts`) turns
  them into a Prisma filter for the tenant client. A value is only ever a parameter: `%` and `_` are ordinary letters.
- `is_not` and `none` are the exact opposite of `is` and `any`: contacts without a value are included.
- **A segment that names something that is gone** (a deleted tag, field, choice or campaign) answers 409 `segment_needs_attention` until it
  is changed. Ignoring the rule would send to people who were meant to be left out.
- Create, change, delete: `drafts.write` (Owner, Admin, Editor), logged with the name and the changed fields, never the values. Everyone reads.
- **Four ready segments** are copied into every business (platform setting `contacts.segment_presets`). They are ordinary segments after that.

- **31 Dec 2026 (D47):** AI can turn a plain sentence into rules. It fills the builder; a person checks and saves.

## Who receives a message

- `segments.resolve` pages through the segment and passes every page through `consent.filterEligible`; the others are counted by reason.
- `segments.snapshot` stores the list an approval is about. The approval shows that number, and it counts for the Autopilot limits.
- `segments.snapshotRecipients` is the list at send time: the snapshot, minus who withdrew consent, was deleted or lost the address
  since. **Nobody is ever added** after the approval.
- An action declares `recipientSnapshot`; the gateway refuses it when nobody on the list may be messaged (409 `no_eligible_recipients`), also on approve.

## Speed: 50,000 contacts

Count with first page on a local machine, budget 300 ms (`segments.perf.integration.test.ts`):

| Rules                                                                  | 50,000 contacts in all | One of many businesses, 1.9 million contacts in all |
| ---------------------------------------------------------------------- | ---------------------- | --------------------------------------------------- |
| A city; not a city; without a tag                                      | 25–34 ms               | 41–43 ms                                            |
| Meta leads of the last 90 days, not customers, consent given; or a tag | 62 ms                  | 220 ms                                              |

The test measures the first column, in a throwaway database that it drops. The second was measured once, on 28 Dec 2026.

Counts are kept for 30 seconds per process. Three things made the difference:

- **Rules about the same touch are merged** into one condition, because each one was a join over all touches.
- **Statistics:** PostgreSQL refreshes them after 10 % of a table changed. In a shared table a 50,000-contact import never reaches that, and
  "without this tag" took 21 s on old statistics. The three contact tables now use 1 %. **Limit:** for about a minute after a very large
  import, such a count can still be slow.
- **JIT is off for the segment queries only** (count, preview, contacts, resolve): it cost 200 to 300 ms per query to save nothing.
  `readWithoutJit` in `packages/db` runs each query in a short transaction that starts with `SET LOCAL jit = off`. The setting ends with the
  transaction, so it works behind Supabase's transaction pooler and never reaches another query. Nothing is set on the role or the database.
