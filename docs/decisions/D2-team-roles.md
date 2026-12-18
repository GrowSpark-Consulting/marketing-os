# D2: Team roles

**Status:** Decided, 15 Dec 2026.

**Decision:** four roles per business membership: **Owner, Admin, Editor, Viewer** (Viewer kept).

| Action                                                  | Owner             | Admin | Editor | Viewer |
| ------------------------------------------------------- | ----------------- | ----- | ------ | ------ |
| See everything in the business                          | ✓                 | ✓     | ✓      | ✓      |
| Create and edit drafts (ads, pages, posts, messages)    | ✓                 | ✓     | ✓      |        |
| Approve items in the Approvals inbox (V1 plan 9.7)      | ✓                 | ✓     |        |        |
| Invite and remove members, change roles below Owner     | ✓                 | ✓     |        |        |
| Business settings, limits and autonomy level            | ✓                 | ✓     |        |        |
| Connected accounts, delete business, transfer ownership | ✓ (with re-login) |       |        |        |

**Rules (day 3):** a business always keeps at least one Owner; an Admin cannot change or remove an
Owner; nobody can invite with a role higher than their own. Roles are checked in the API with the
permission map, never only in the UI.

**Update, 18 Dec 2026 (D19, D22):** three permission keys added for Admin-and-above actions on shared
business data, Owner and Admin only: `contacts.delete` (soft delete and restore contacts),
`contacts.export` (CSV export, logged) and `media.delete`. The four roles and the table above are
unchanged; contact import stays with `drafts.write` (Owner, Admin, Editor).
