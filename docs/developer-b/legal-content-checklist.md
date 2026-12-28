# Legal content: what must be approved and how to replace it

For Raja and whoever approves the legal text. The pages are built; the words are not approved. The
developers do not write or change legal wording.

## Privacy Policy (`/privacy`)

The page shows `apps/web/content/legal/privacy.md` as it is. That text is a **placeholder** and says so.
These sentences make a promise or state a fact, so each needs a yes, a correction or removal:

| Section | Sentence in the placeholder                                                                              | Question                                                                                                  |
| ------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Top     | "Effective date: 24 December 2026"                                                                       | What is the real date? It must not be before approval                                                     |
| 1       | Operated by McCarthy Labs Pte. Ltd.; "contact us using the support details published in the application" | Which address, and is a postal address or a data protection contact needed?                               |
| 2       | The list of information collected                                                                        | Is it complete? It does not name visitor IP addresses, AI processing of content, or our service providers |
| 2       | Tokens are stored "securely in our encrypted vault"; "We never see or store your Facebook password"      | May we state this publicly in these words?                                                                |
| 3       | The purposes listed                                                                                      | Is the list complete, and is a legal basis needed for the countries we serve?                             |
| 4       | Meta data is deleted "within 30 days"                                                                    | Do we commit to 30 days? The data-deletion page says the same (`META_DATA_DELETION_TEXT`)                 |
| Missing | Retention periods, users' rights, transfers between countries, children, changes to the policy           | Which of these are required?                                                                              |

### To replace the text

1. Receive the approved text in writing, with the approver's name and the date.
2. Replace the content of `privacy.md`. Keep `Effective date: …` on a line of its own at the top.
3. Supported: `#`, `##`, `###`, paragraphs, `-` and `1.` lists, `>` notes, `**bold**` and
   `[text](https://…)`, `mailto:` and same-site links. No tables, images or HTML.
4. Remove the line "Placeholder text for Meta app review setup…".
5. Check that the company is written exactly `McCarthy Labs Pte. Ltd.` everywhere.
6. Update the date in `apps/web/src/app/privacy/privacy.test.tsx` and run the web tests.
7. After deployment, open `/privacy` in a private window (no sign-in) on a computer and a phone.
8. Put the final address in the Meta app settings (Privacy Policy URL).

## Terms of Service (`/terms`)

The page is built and **has no text**: it says "Waiting for approved content". The developers have not written
any terms. Needed from Raja: the approved text, the approver's name and the date.

To publish it, put the text in `apps/web/content/legal/terms.md` under its title, in the same format as the
Privacy Policy (steps 1 to 5 above), with `Effective date: …` on a line of its own at the top. That line removes the
notice and lets search engines find the page: do not add it to a draft. Then change the test
`apps/web/src/app/terms/terms.test.tsx`, which checks that there is no text yet.

## Data deletion page (`/meta/data-deletion`)

| Item            | Where it lives                                                        | Needed                                                                                 |
| --------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Page text       | `META_DATA_DELETION_TEXT` in the shared contracts (Raja, 19 Dec 2026) | Nothing, unless the 30 days change. A completed request still reads "We are deleting…" |
| Support address | Platform setting `support.email`, set by Developer A with a migration | The confirmed address. The seeded value is only a proposal                             |

## Consent and onboarding wording

| Item                                        | Decision                                | State                |
| ------------------------------------------- | --------------------------------------- | -------------------- |
| Consent wording for contact imports         | `docs/decisions/D19-contacts.md`        | Draft until approved |
| Onboarding questions, choices, starter text | `docs/decisions/D18-chat-onboarding.md` | Draft until approved |
