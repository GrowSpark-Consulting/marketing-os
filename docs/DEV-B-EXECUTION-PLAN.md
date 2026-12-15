# Developer B Execution Plan — Marketing OS
**Role:** Media, Website/Blog, WhatsApp/Email, Automation & Social  
**Working model:** Full-stack feature ownership (database + API + UI + integrations + tests)  
**Scope:** P0 only  
**Planning horizon:** 14 weeks + 1 contingency week  
**Product owner:** Raja / GrowSpark  
**Revised:** 15 Dec 2026, to remove ownership collisions with Developer A (section 0)

---

## 0. Kickoff decisions that remove collisions (same text in both plans)

1. **One owner for `apps/sites`.** Developer B owns all of `apps/sites`: section components and the renderer runtime (host lookup, snapshot loading, caching, SEO, Meta Pixel, GA4, WhatsApp button). A does not edit it.
2. **Website backend is B's.** The website, landing-page, publishing, domain and form backend from the Week 4 Backend Plan (days 23–27) is built by B, not A. A provides the shared services it uses (approvals, contacts, AI gateway, task registry, vault, events).
3. **Contracts are split by owner.** A owns shared contracts in `packages/contracts/src/shared/` (auth, businesses, Brain, AI, contacts, approvals, activity, notifications, task registry, vault, events, Meta). B owns its module contracts in `packages/contracts/src/modules/<module>/` (media, website, domains, forms, blog, whatsapp, email, automation, social, module dashboards). Each reviews changes that touch the other's code.
4. **Database schema is split by file.** Prisma multi-file schema: one schema file per module under `packages/db/prisma/schema/` (`a-*.prisma` for A's models, `b-*.prisma` for B's). Each developer edits only their own files. Before merging a migration: rebase on `main`, regenerate the migration, and run the migration check in CI. Never edit the other developer's migration.
5. **Shared foundation comes first.** Vault, AI layer and credits, background jobs with the outbox, action gateway, approvals, notifications and activity log are built by A in Week 1, exactly as in the Week 1 Backend Plan, because B's screens and both developers' modules depend on them from Week 1.
6. **One API format.** The Week 1 Backend Plan format is the only one: errors are `{ error: { code, message, details?, requestId } }`; lists are `{ data, nextCursor }`; single items are the object itself. No `success` wrapper.
7. **Screens.** In Weeks 1–4, B builds every screen in `apps/web`, including the screens for A's domains, as in the Frontend Plan. From Week 5, each developer builds the screens for their own modules. A builds the main dashboard screen (P0). Shared shell changes (sidebar, layout, auth state) go through B's review.
8. **Media library.** B owns the media library end to end from Week 2 (screens, API, tables, R2 uploads). A owns only the shared R2 signing and key-prefix conventions.

---

## 1. Mission and ownership

Developer B owns complete implementation and production readiness for:

1. Media library (product UI, storage integration and media metadata)
2. Website and landing-page builder with its backend (section library, page APIs, AI site generation through A's gateway, publish snapshots, version history), the whole customer-site renderer in `apps/sites`, domains and forms
3. Blog and SEO P0 workflows
4. WhatsApp connection, templates, broadcasts and shared inbox
5. Email domain setup, campaigns and delivery analytics
6. Marketing automations and instant lead-response consumer
7. Facebook/Instagram social publishing, calendar and content planning
8. Website/messaging/social dashboard interfaces and their module data APIs

B owns both frontend and backend for these features. B is not a frontend-only developer.

### Explicitly not owned by B
- Core authentication, tenant membership and role engine
- Business Brain source of truth and AI gateway/credit ledger
- Shared contacts database and contact lifecycle APIs
- Shared approval engine and activity/notification platform
- Shared scheduled-task registry
- Meta Ads campaign management and Meta Ads connector
- Main dashboard aggregation, cross-module lead funnel and the main dashboard screen

B consumes A's shared services through published contracts. B does own module-specific API endpoints, tables, workers, provider connectors and screens.

---

## 2. Source-of-truth and non-negotiable product rules

Use this precedence:
1. Latest approved V1 Project Plan and recorded decisions
2. Relevant Week Backend Plan / Frontend Plan
3. Repository `CLAUDE.md`
4. Chat discussion

If sources conflict, stop and raise a decision request. Do not silently change scope.

### Product / rollout
- GrowSpark uses the first deployment.
- Then support 5–6 independent client deployments.
- Build SaaS-ready from the first line: one codebase, tenant-scoped data, configuration/feature flags rather than client forks.

### Stack from the project plan
- Node.js 24 LTS, TypeScript strict, pnpm monorepo
- Express 5, Prisma, Zod
- PostgreSQL with pgvector
- Redis + BullMQ
- Next.js
- Render Singapore for API/worker/database/Redis; Vercel for web/customer-site projects
- Cloudflare R2 for files
- OpenAI via A-owned server-side gateway; do not create a second AI provider gateway

Do not replace stack choices without a documented decision.

### Security / product rules
- Every business-owned record is tenant-scoped.
- Business context comes from authenticated membership and validated route context, never trusted from arbitrary browser payloads.
- Provider tokens are encrypted and used server-side only through A's vault contract.
- Never expose provider tokens or API keys to browser, response, logs or error reporting.
- Assist is default autonomy mode.
- Actions that message a segment, publish a new website/domain, change live assets or otherwise match the V1 approval matrix require A's approval gateway.
- Every important user/AI action is logged through shared activity service.
- External webhooks and queued jobs must be idempotent.
- Use A's contacts service; do not create a duplicate contact store.
- Use A's shared scheduled-task registry; do not create a separate scheduling system.
- Use A's AI gateway and credit metering; do not call OpenAI directly from B's modules.

---

## 3. Folder and file ownership

Confirm actual repo structure before creating folders. The names below follow the plans; do not restructure the monorepo without agreement.

| Path | B's authority |
|---|---|
| `apps/web/` | Own all B-assigned routes, screens, components and hooks; coordinate shared shell changes |
| `apps/sites/src/sections/` | Own section presentation components |
| `apps/sites/` renderer/runtime outside `src/sections/` | Own: host lookup, snapshot loading, caching, SEO, Meta Pixel, GA4, WhatsApp button (section 0) |
| `apps/api/` | Own B module folders (for example `apps/api/src/modules/<module>/`); do not edit A-owned shared middleware |
| `apps/worker/` | Own B module job handlers only; use shared queue/registry |
| `packages/db/` | Own B's schema files (`b-*.prisma`) and their migrations; never edit A's schema files or the shared client |
| `packages/contracts/src/modules/` | Own B's module contracts; A reviews only where shared services are used |
| `packages/contracts/src/shared/` | Read and review; request changes from A with a "Contract request" issue |
| `packages/connectors/` | Own B provider connectors (WhatsApp, email, social) within agreed connector conventions |
| `packages/core/`, `vault/`, `ai/`, `queue/` | Read/use shared services; do not duplicate or modify without agreement |
| `infra/`, root config, CI | Coordinate with A; both review |
| `docs/decisions/`, `docs/api/`, `docs/events/` | Maintain B module documentation; request shared contract updates from A |

**Boundary:** settled by the kickoff decisions in section 0. In Weeks 1–4 B also builds all screens in `apps/web` for A's domains, as in the Frontend Plan; the media library (Week 2) and the website module (Week 4) are B's full-stack work. Do not have both developers editing the same folder or file.

**Migration rule:** B owns migrations for B-owned tables, defined only in B's schema files. If a change needs both A and B tables, split it into two migrations, one per owner. Rebase and regenerate before merging; CI checks that migrations apply in order to an empty database.

---

## 4. Shared contracts B must consume

A publishes and maintains shared contracts in `packages/contracts/src/shared/`. B uses them through the generated API client and MSW mocks, and requests additions via issues named `Contract request: <capability>`. B writes its own module contracts in `packages/contracts/src/modules/` and does not wait for A.

All APIs use the one response format from the Week 1 Backend Plan (section 0, item 6): errors `{ error: { code, message, details?, requestId } }`, lists `{ data, nextCursor }`, single items as the object itself.

Required shared services:
- Auth/session and business membership context
- Role/permission checks
- Business Brain read APIs and AI generation requests
- AI credit estimate/job status
- Contacts create/match/update, consent, timeline and segmentation
- Shared R2 signing and key-prefix conventions (B owns the media library and its API end to end)
- Approval request/status APIs and action gateway
- Activity log and notification APIs
- Scheduled-task registry create/list/pause/reschedule/cancel/run/retry
- Secret vault / connection-token storage contract
- Domain event envelope and outbox/inbox conventions

### Shared event envelope
```ts
type DomainEvent<T> = {
  id: string;
  type: string;
  version: number;
  businessId: string;
  occurredAt: string;
  source: string;
  entityId: string;
  data: T;
};
```

### Events B produces
- `form.submitted`
- `lead.received` for website forms (coordinate with A; contact creation remains A-owned)
- `message.sent`
- `message.delivered`
- `message.opened`
- `message.clicked`
- `message.bounced`
- `message.unsubscribed`
- `post.published`
- `blog.published`
- `website.published`
- `domain.verified`

### Events B consumes
- `lead.received` from Meta or website
- `contact.created` / `contact.updated`
- `approval.completed`
- shared scheduled-task execution events
- Brain accepted/updated events
- business AI pause / autonomy settings

Events must be idempotent and tenant-scoped.

---

## 5. Week-by-week execution plan

The sequence below is a two-developer adaptation of the V1 and Week 1–4 plans. Work in small daily slices; the week is a planning boundary, not permission to skip unfinished exit criteria.

### Week 1 — Application shell and media foundation
**Goal:** Usable app shell, mocked contract-driven UI, media storage design ready; B begins vertical-slice full-stack media work only after kickoff path ownership is agreed.

- Day 1: Read all plans and inspect repository; agree feature ownership and path boundaries; set up Next.js app in `apps/web`, Vercel preview, design tokens and base components.
- Day 2: App shell under `/b/{businessId}/...`; sidebar for six modules, Approvals and Settings; sign-in/sign-up screens against A's selected provider contract; MSW mock setup.
- Day 3: Generated API client using A's contracts; bearer token, request ID, standard error format, idempotency key; business create/switcher, team/settings screens using mocks.
- Day 4: AI usage card, heavy-task notice and allowance banners using A's AI usage contract; no AI-key settings screen.
- Day 5: Job progress hook, AI-working/paused states, Write-with-AI and AI draft components against mocks.
- Day 6: Approvals inbox, notifications and activity screens using A's contracts; safe against double clicks.
- Day 7: Staging integration, Playwright smoke tests for sign-in/business/team/approval; confirm the section 0 decisions are in the repository (folders, schema files, contracts folders).

**B deliverables:** `apps/web` shell, design system, generated API client, MSW mocks, foundation screens, smoke tests. Media-library design.

**Exit gate:** B's screens type-check against contracts; business route shows neutral no-access page on unauthorized business; staging smoke test passes.

### Week 2 — Brain, onboarding, contacts UI and media library
**Goal:** User can complete onboarding, review Brain, manage contacts and upload media.

- Day 8: Brain editor (sections, services, offers, audiences); AI draft badges, accept/reject UI; consume A's Brain contracts.
- Day 9: Write-with-AI on Brain fields; brochure upload to R2; confirm card groups extracted items, allows edits and requires explicit Confirm before saving.
- Day 10: Chat onboarding UI in specified order; website scan progress; confirm card; empty dashboard and next-steps checklist.
- Day 11: Contact list/search/filters/pagination; contact detail/timeline; lead stage New/Contacted/Customer with ₹ value/Lost; channel consent, tags, custom fields and duplicate review.
- Day 12: Import wizard, column mapping, consent basis, validation report; export. Media library end to end: B's `media_assets` tables and contracts, signed upload endpoint using A's R2 conventions, completion endpoint, worker that checks the real file type and makes thumbnails, list/edit/delete API; screens with folders, tags, alt text, direct upload progress and thumbnails.
- Day 13: Facebook connected-account screens and asset picker using A's Meta contracts; connection status and reconnect UI.
- Day 14: Staging end-to-end onboarding, Brain, contacts and media; accessibility/responsive pass; Week 2 summary.

**B deliverables:** Brain/onboarding UI, contact UI, import/export UI, media library end-to-end feature, connection settings UI.

**Exit gate:** User completes onboarding; AI drafts are visibly unaccepted until confirmed; contacts and media work on staging.

### Week 3 — Meta Ads screens (B's UI only)
**Goal:** A user can build, review and publish a lead campaign using A's Meta backend.

- Day 15: Ad account picker with health checks (currency, timezone, payment method, Pixel, Page); reasons ads cannot run; default account/Page and refresh.
- Day 16: Lead form builder (standard/custom questions, privacy link, thank-you screen); leads inbox with source campaign/form.
- Day 17: Campaign wizard steps 1–2; goal limited to P0 Get Leads; campaign/ad-set targeting, location, interests, radius, age, gender, placements, budget and dates; field-level errors and draft persistence.
- Day 18: Media picker for single image/carousel; three AI copy variants; audience suggestions; lead collection choice; pass/warning/fail checklist.
- Day 19: Review/publish screen, waiting-for-approval state, payment-method recheck UI, progress, retry/delete after partial failure.
- Day 20: Campaign list with status/spend/leads/CPL; pause/resume/budget edit with approval states.
- Day 21: Meta dashboard charts: pacing, reach, clicks, CTR, CPM, leads, CPL, best/worst, fatigue warning, latest leads, date range/comparison; joint App Review screen walkthrough.

**B deliverables:** All Meta Ads screens and E2E UI flow. A owns the Meta connector, APIs, campaign state machine and insights sync.

**Exit gate:** GrowSpark test campaign can be created/published through the UI; lead appears in inbox and contacts; App Review screens are ready.

### Week 4 — Website module, full stack
**Goal:** GrowSpark's AI-generated website and landing page are edited, approved, published and live with forms. B builds the website items of the Week 4 Backend Plan (days 23–27) and their screens; A provides approvals, contacts, the AI gateway, the task registry and the vault.

- Day 22: Video selection/processing status in the Meta wizard; record App Review screen videos with A.
- Day 23: Backend: section library contracts (one Zod schema per section type, D24), `sites`, `pages`, `section_templates` tables, page manager and section editor APIs, safe structured rich text. Screens: page list, navigation, section editor with add, reorder, edit, hide, duplicate, delete, save and insert templates. No free drag-and-drop.
- Day 24: Backend: `site.generate` job through A's AI gateway (heavy task, needs confirmation), Write with AI per section, `site.publish` through A's approval gateway, immutable snapshots in the `sites-published` R2 bucket, `site_versions`, rollback. Screens: generation progress with the heavy-task notice, publish approval state, version history and rollback.
- Day 25: Renderer in `apps/sites`: host map lookup, snapshot loading (never calls our API), caching and refresh after publish, free platform address (D25), SEO basics, Meta Pixel, GA4, WhatsApp click-to-chat button; mobile-first section components (hero, text, features, services, testimonials, pricing, FAQ, gallery, contact form, CTA, map, contact details), structured content only, no raw HTML.
- Day 26: Backend: domains through Vercel's API (modes 1–3 and fallback, the mode matching the scanned site platform shown first), verification and SSL job, new domain live through A's approval gateway, `site_domains`. Screen: mode, DNS records, rewrite rules, live/SSL status, approval state.
- Day 27: Backend: `forms` and `form_submissions`, public submit endpoint (business from host and form ID, honeypot, fill time, rate limits), contact find-or-create through A's contact API with consent wording and UTM source, `form.submitted` event, team alert. Screens: form builder (fields, exact consent wording per channel, success message, continue on WhatsApp), landing and campaign pages under `/offers`, landing-page choice in the Meta wizard.
- Day 28: Isolation tests for every website route; security pass (CORS, unsafe content, private origins, renderer read-only key); end-to-end on staging: generate, edit, publish via the Approvals inbox, roll back, submit a form, site still loads with the API stopped.

**B deliverables:** Website backend and screens, the whole `apps/sites` renderer, domains, forms and landing pages.

**Exit gate:** Published snapshot renders on mobile and desktop, also with the API stopped; a form creates or matches a contact through A's contact API; approval and rollback work.

### Week 5 — Blog and SEO P0
- Day 29: Blog dashboard, monthly topic plan screen from Brain/services/customer questions.
- Day 30: AI blog draft generation UI with title, meta description, headings, FAQ, internal links and images.
- Day 31: Rich blog editor and preview.
- Day 32: SEO checklist score and one-click fixes.
- Day 33: Scheduling UI using shared task registry.
- Day 34: Public blog pages under /blog in B's renderer; sitemap and SEO tags; RSS is P1, not included.
- Day 35: End-to-end approved topic plan → draft → edit → schedule → publish.

**Deliverables:** Blog topic plan, AI drafts, editor, SEO checklist, scheduling and automatic publishing.

### Week 6 — WhatsApp connection and inbox foundation
- Day 36: WhatsApp Embedded Signup UI and connection status.
- Day 37: Template manager, AI-written template request via A's AI gateway, submission and approval status.
- Day 38: Inbox list, conversation view, assignment, internal notes.
- Day 39: Message composer, 24-hour window handling, approved template fallback.
- Day 40: Incoming message webhook and persistence; tenant-safe conversation access.
- Day 41: Consent and opt-out UI; channel eligibility messages.
- Day 42: Staging test with approved test number; document Meta Tech Provider / production dependencies.

**Deliverables:** WhatsApp connection, templates, inbox, assignment, notes, inbound/outbound message flow.

### Week 7 — WhatsApp broadcasts and lead response
- Day 43: Segment picker using A's contacts/segments API.
- Day 44: Broadcast composer and personalization preview.
- Day 45: Cost preview and approval request before sending to a segment.
- Day 46: Broadcast scheduling through shared task registry.
- Day 47: Delivery status, retry, failure and per-recipient result UI.
- Day 48: Consume `lead.received`; send instant response only when consent and approved template permit.
- Day 49: Team call reminder integration; test lead response within one minute; verify duplicate events do not duplicate sends.

**Deliverables:** WhatsApp broadcasts, cost preview, scheduling, delivery status, P0 instant lead response and call reminder.

### Week 8 — Email and automation P0
- Day 50: Email sending-domain wizard; SPF/DKIM/DMARC status.
- Day 51: Email template library and block editor.
- Day 52: Email campaign builder and segment selection.
- Day 53: Send/schedule through provider and shared task registry; request approval for segment broadcasts.
- Day 54: Delivery/open/click/bounce/unsubscribe events and analytics UI.
- Day 55: When → Then automation builder for P0 lead follow-up.
- Day 56: Email fallback workflow, unsubscribe handling and end-to-end tests.

**Deliverables:** Email domain verification, templates, campaigns, scheduling, tracking, unsubscribe and P0 automation.

### Week 9 — Social Media foundation
- Day 57: Facebook Page and Instagram professional account connection UI; consume shared Meta connection permissions/asset contracts.
- Day 58: Social account capability/status screen.
- Day 59: Composer with one adapted post per network, per-network caption/hashtag/image-size edits and preview.
- Day 60: Image/video/carousel selection from shared media library.
- Day 61: Draft → Review → Scheduled → Published state UI and approval integration.
- Day 62: Content calendar month/week views.
- Day 63: Scheduling queue and preset time slots using shared task registry.

**Deliverables:** Facebook/Instagram connection, composer, previews, media formats, calendar, queue and approval UI.

### Week 10 — Social publishing and AI content
- Day 64: Facebook/Instagram publish connector and provider validation.
- Day 65: Publishing worker, retry and per-network status.
- Day 66: Drag-to-reschedule calendar behavior and conflict handling.
- Day 67: AI captions/hashtags through A's AI gateway; language selection.
- Day 68: Monthly AI content plan from goals, festivals, offers and blog posts.
- Day 69: Bulk approval and plan-level approval behavior.
- Day 70: Social analytics screen and end-to-end publish verification.

**Deliverables:** P0 Facebook/Instagram publishing, scheduling, AI captions/hashtags, monthly plan, approval and analytics.

### Week 11 — Module dashboards and integration
- Website/blog dashboard: visitors, page views, top pages, form submissions/leads by page, landing conversion, posts published/scheduled.
- Messaging dashboard: sends, delivery, read/reply, open/click/bounce/unsubscribe.
- Social dashboard: published/scheduled, per-network performance where APIs provide it.
- Emit normalized events for A's main dashboard aggregation (A builds the main dashboard screen).
- Verify forms → contacts, Meta leads → instant WhatsApp response, blog/social publishing → analytics.
- Test approval states for website/domain publish, broadcasts and live social changes.

**Deliverables:** Website, messaging and social module dashboard interfaces/data endpoints; event integration.

### Week 12 — Cross-module QA
- Run complete user journeys with A.
- Test provider failures, token expiry/reconnect and webhook retries.
- Test duplicate event handling and duplicate sends prevention.
- Test consent and unsubscribe enforcement.
- Test scheduled jobs, pause/reschedule/cancel/retry through shared registry.
- Test website renderer while app/API is unavailable (published snapshots must remain served).
- Test responsive UI, keyboard navigation, empty/loading/error states and browser compatibility.
- Fix B-owned defects only; log cross-owner defects with clear reproduction steps.

### Week 13 — Production readiness
- Verify production WhatsApp Tech Provider / Embedded Signup approvals.
- Verify email sending domain and deliverability setup.
- Verify Facebook/Instagram publishing permissions.
- Verify customer domain DNS and SSL.
- Verify published website snapshots, rollback and forms.
- Verify media permissions and signed URLs.
- Verify backups, monitoring and rollback with A.
- Complete production smoke tests and owner handoff.

### Week 14 — GrowSpark launch and stabilization
- Launch B-owned modules for GrowSpark.
- Monitor failed publishing, webhook retries and message delivery.
- Fix production defects.
- Confirm module dashboards receive real events.
- Document operational runbooks and known limitations.
- No new P1/P2 features.

### Week 15 — Contingency
Reserved for external approval delays, integration defects and release blockers. Do not use for scope expansion.

---

## 6. B-owned API endpoint inventory

Exact paths must follow approved contracts and A's shared route conventions. This is an ownership inventory, not permission to invent incompatible routes.

| Domain | B owns |
|---|---|
| Media | Upload lifecycle, metadata, folders/tags/alt text, list/delete; use approved R2 signing conventions |
| Websites | Sites/pages, section CRUD/reorder, templates, generation job orchestration, drafts |
| Publishing | Snapshot publish, version history and rollback (API and screens); approvals through A's gateway |
| Customer-site renderer | Host lookup, snapshot loading, caching, SEO, tracking, WhatsApp button, section components |
| Domains | Domain connect, verification status, DNS/rewrite instructions, SSL status |
| Forms | Form schema, submission validation, spam checks, UTM capture; contact creation through A |
| Blog | Topic plans, posts, editor, SEO checklist, schedule and publish |
| WhatsApp | Embedded Signup flow, templates, conversations, messages, broadcasts, delivery states |
| Email | Sending domains, templates, campaigns, recipients, event processing, unsubscribe |
| Automation | P0 When → Then definitions and execution handlers; use shared registry |
| Social | Accounts/capabilities, composer drafts, per-network variants, schedule/publish, analytics |
| Module dashboards | Website/blog, messaging and social metric endpoints |

---

## 7. Database ownership

B owns these business-scoped models (actual names must be reconciled with existing schema before implementation):

- MediaAsset, MediaFolder, MediaTag, MediaMetadata
- Site, SitePage, SectionTemplate, SiteVersion, SiteDomain
- Form, FormSubmission
- BlogTopicPlan, BlogPost, BlogSEOData
- WhatsAppConnection metadata (provider tokens remain in A's vault), WhatsAppTemplate, Conversation, Message, Broadcast, BroadcastRecipient
- EmailDomain, EmailTemplate, EmailCampaign, EmailRecipient, EmailEvent, Unsubscribe
- AutomationDefinition, AutomationStep, AutomationExecution
- SocialAccount metadata (tokens remain in A's vault), SocialPost, SocialPostVariant, SocialSchedule, SocialPublishAttempt, SocialMetric

A owns contacts, approvals, shared job registry, vault and common event infrastructure. Do not duplicate those tables.

---

## 8. Approval, consent and scheduling rules

### Approval requests
Use A's approval gateway for:
- WhatsApp/email broadcast to a segment
- New website publish and new domain going live
- Changes to already-live website content when the V1 approval matrix requires it
- Social actions that meet the V1 approval matrix (new ad/boost/live changes are A-owned; social publishing follows approved monthly content plan rules)
- Any connected-account change (Owner-only, re-login)

Do not build a second approval queue or local approval table.

### Consent
- Check channel-specific consent before sending.
- Respect one-click email unsubscribe.
- Honor WhatsApp opt-out and provider policy.
- Instant lead response is allowed only using an already-approved template and valid consent/eligibility.
- Never treat a form submission as blanket consent for every channel.

### Scheduling
- All jobs use A's shared task registry.
- Store business timezone and schedule in that timezone.
- Support pause, reschedule, cancel, run now and retry through shared task APIs.
- Job handlers must be idempotent and safe under retries.

---

## 9. Definition of done for every B-owned feature

- [ ] Requirements mapped to P0 source feature
- [ ] Module contract published in `packages/contracts/src/modules/` (shared-service needs requested from A)
- [ ] Response format matches section 0, item 6 (no second format)
- [ ] Database migration reviewed
- [ ] Tenant and role authorization tested
- [ ] Zod validation and consistent errors
- [ ] Consent and approval rules applied
- [ ] External side effects are idempotent
- [ ] Scheduled work uses shared registry
- [ ] AI uses shared gateway and credits
- [ ] Unit and integration tests pass
- [ ] E2E test covers user-visible workflow
- [ ] Loading/error/empty states implemented
- [ ] OpenAPI/event docs updated
- [ ] Staging evidence attached to PR
- [ ] No secrets in browser, logs or error output

---

## 10. Claude Code session prompt

Paste at the start of each B session:

> You are Developer B, full-stack owner of Media Library, Website/Landing Pages/Blog, WhatsApp/Email, P0 Automations, Facebook/Instagram Social and their module dashboards. Read `CLAUDE.md`, `docs/V1-Project-Plan.pdf`, `docs/Frontend-plan.md`, the relevant Week Backend Plan, `docs/DEV-B-EXECUTION-PLAN.md` (section 0 first), current decisions and sprint status. Inspect the repository before changing files. Implement both frontend and backend only in your assigned feature paths, including the website backend and all of `apps/sites`; edit only B's schema files and module contracts. Consume A's contracts for auth, tenant context, Brain, AI, contacts, approval, activity, notifications, vault and scheduled jobs. Do not create duplicate shared services. Request contract changes from A and keep building against MSW mocks while waiting. Keep P0 scope only. Implement one task at a time, run relevant tests, show changed files and evidence, update status, and stop for review. Never claim completion without test output and staging evidence.

---

## 11. Daily handoff template

```md
## Developer B — Daily Handoff
Date:
Task / issue:
Status: Backlog | In Progress | Blocked | Review | Done
Files changed:
API contracts requested/consumed:
DB migrations:
Events produced/consumed:
External provider tested:
Consent/approval checks:
Tests run + results:
Staging evidence:
Dependency for Developer A:
Blockers / decisions needed:
Next task:
```
