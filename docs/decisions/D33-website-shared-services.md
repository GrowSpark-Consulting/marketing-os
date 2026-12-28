# D33: Shared services for the website module: form contacts and publishing approvals

Status: accepted, 28 Dec 2026 (days 23 to 27, Developer A). Sources: V1 plan 3.2, 9.1, 9.6, 9.7; Week 4 plan days 23 to 27.
How to call them: `docs/api/week-4-contract-answers.md`. What a website contract needs: `docs/reviews/week-4-dev-b-contracts.md`.

## Contacts from a website form

**One entry point:** `contacts.fromWebsiteForm(ctx, submission, { inTransaction })` in `@marketing-os/gateway`. The website module never
reads or writes the contact tables.

- **Same rules as a Meta lead** (D19): `findOrCreateContact` in one serializable transaction that is run again on a conflict.
  With it are written the lead (`website_leads`), the timeline entry `form.submitted`, `lead.received` (source `website_form`) and an
  activity entry with IDs only.
- **No usable phone or email:** outcome `no_contact`. Nothing is written by us, also no `lead.received`.
- **Consent only from ticked boxes,** each with its exact wording. The proof keeps the time, the IP address and, new,
  the page and the browser (`contact_consents.page_path`, `user_agent`). Without a consent, IP and browser are not stored here.
- **The business is the context's.** The input has no `businessId`, and one in it is refused.
- **Campaign:** `utm_campaign` and `utm_content` count only when they are this business's own campaign and ad (UUIDs of day 19). The ad
  is enough; when the two disagree, neither counts. Other values are kept as text in `website_leads.utm`. Another business's ID looks
  like an unknown one.
- **A repeat** (same `submissionId`) returns the first result and writes nothing.
- **`inTransaction`** lets the module store its own submission and alert the team together with the contact, or not at all.

`website_leads` belongs to Developer A. `submission_id`, `site_id` and `form_id` have no foreign keys: those tables are Developer B's and
came later. Personal data: `Restrict`, deleted by the contact's erase.

## Publishing a site and putting a domain live

Two gateway actions, `site.publish` and `domain.go_live` (permission `drafts.write`):

| Who asks       | First publish of a site | Later publish or rollback | A domain goes live |
| -------------- | ----------------------- | ------------------------- | ------------------ |
| Owner or Admin | inbox                   | at once                   | inbox              |
| Editor         | inbox                   | inbox                     | inbox              |
| AI             | inbox                   | inbox                     | inbox              |

- **"Inbox" also for an Owner's or Admin's own request.** This differs from D16 item 2, where they approve themselves at the click.
  They may decide on their own request, but it is a second, deliberate step: these two put something in front of the
  public for the first time. The action registry has a new rule for it, `alwaysAsk`.
- **The AI always waits,** also on Autopilot with live changes allowed.
- **Checked again on approve.** A draft that changed closes the approval (409 `draft_changed`) and the person who asked is told.
- **The website module gives the facts** (`WebsiteModule`: was it published before, the draft's version, is the domain verified) and
  attaches its handlers to `sitePublishJob` and `domainGoLiveJob`. Until it is connected both actions answer 503, so nothing is
  queued that nobody handles.
- They cannot be started through `POST …/actions`, only through the module's own routes.

## Not chosen

- **Dev B calls `findOrCreateContact` herself:** every caller would write the timeline, the event and the campaign link its own way.
- **Consent wording from the browser:** then the proof would be the visitor's word, not ours.
- **A foreign key to `form_submissions`:** the table does not exist yet, and a lead has to outlive the 90 days of a submission.
