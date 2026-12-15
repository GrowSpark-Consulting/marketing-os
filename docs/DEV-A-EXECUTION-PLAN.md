# Developer A Execution Plan — Marketing OS
**Role:** Platform, AI, Contacts, Meta Ads & Analytics  
**Working model:** Full-stack feature ownership (database + API + UI + integrations + tests)  
**Scope:** P0 only  
**Planning horizon:** 14 weeks + 1 contingency week  
**Product owner:** Raja / GrowSpark  
**Revised:** 15 Dec 2026, to remove ownership collisions with Developer B (section 0)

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

Developer A owns complete implementation and production readiness for:

1. Platform foundation and tenant security
2. Business Brain, onboarding services and AI gateway
3. Contacts, consent, lead lifecycle and segmentation
4. Meta Ads and Meta lead acquisition
5. Shared approval, activity and notification services
6. Main analytics aggregation and Meta/lead analytics

A is also the contract owner for shared platform APIs, event envelopes, auth conventions and tenant-context conventions. This does **not** make A the owner of Developer B's module implementation.

### Explicitly not owned by A
- Website/page/blog product implementation, including the website backend and the whole `apps/sites` renderer
- WhatsApp and Email product implementation
- Social publishing product implementation
- Frontend media-library experience (B owns media library end-to-end; A owns shared storage/security conventions only)
- Separate Scheduled Tasks user-facing module (P1; shared registry is P0 infrastructure)
- Screens in Weeks 1–4 (B builds them against A's contracts)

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
- Next.js frontend (owned by B for its assigned screens; A contributes only to A-owned screens)
- Render Singapore for API/worker/database/Redis; Vercel for web/customer-site projects
- Cloudflare R2 for files
- OpenAI via server-side key only; meter AI usage per business in credits

Do not replace stack choices without a documented decision.

### Security / product rules
- Every business-owned record is tenant-scoped.
- Business context comes from the authenticated membership and validated business route, never trusted from arbitrary browser payloads.
- Provider tokens are encrypted and used server-side only.
- OpenAI key never reaches browser, response, logs or error reporting.
- Assist is default autonomy mode.
- Owner can pause AI globally for the business.
- Actions that spend money, message a segment, change live assets or publish a new site/domain require the approval rules in the V1 plan.
- Every important user/AI action is logged.
- External webhooks and queued jobs must be idempotent.
- Export/delete business data must be supported.

---

## 3. Folder and file ownership

Confirm actual repo structure before creating folders. The names below follow the plans; do not restructure the monorepo without agreement.

| Path | A's authority |
|---|---|
| `apps/api/` | Own |
| `apps/worker/` | Own |
| `packages/db/` | Own the shared client, tenant scoping and A's schema files (`a-*.prisma`) and migrations; never edit B's schema files |
| `packages/contracts/src/shared/` | Own shared API/event schemas; B reviews changes that affect B |
| `packages/contracts/src/modules/` | B owns; A reviews only where shared services are used |
| `packages/core/` or `core/` | Own shared auth, tenant context, permissions, errors |
| `packages/vault/` or `vault/` | Own |
| `packages/ai/` or `ai/` | Own |
| `packages/queue/` or `queue/` | Own shared job registry |
| `packages/connectors/meta/` or equivalent | Own Meta connector |
| `apps/web/` | Weeks 1–4: none (B builds all screens). From Week 5: A's own module screens (main dashboard, contact segments) in A's route folders; shell changes reviewed by B |
| `apps/sites/` | Not owned. B owns all of it, renderer included |
| `infra/`, root config, CI | A coordinates; both review |
| `docs/decisions/`, `docs/api/`, `docs/events/` | A maintains contracts and decision records |

**Migration rule:** A owns migrations for A-owned tables, defined only in A's schema files. If a change needs both A and B tables, split it into two migrations, one per owner. Rebase and regenerate before merging; CI checks that migrations apply in order to an empty database.

---

## 4. Shared contract rules

A publishes contracts before implementation is consumed by B. B can use MSW mocks generated from those contracts while A implements the real endpoint.

Every API contract should define:
- HTTP method and versioned route
- Request/response schema (Zod source of truth)
- Auth and role requirements
- Tenant scope
- Pagination and filtering
- Error codes
- Idempotency behavior
- Events emitted/consumed
- Example payloads and tests

Response format (from the Week 1 Backend Plan; the only format):
```ts
// Error, with the matching HTTP status
type ApiError = { error: { code: string; message: string; details?: unknown; requestId: string } };
// List
type ApiList<T> = { data: T[]; nextCursor: string | null };
// Single item: the object itself
```
Error codes: `VALIDATION_ERROR`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `INTERNAL`, plus AI codes `AI_ALLOWANCE_REACHED` and `AI_CONFIRM_REQUIRED`. Do not invent a second response format.

A publishes shared contracts in `packages/contracts/src/shared/`. B publishes its module contracts in `packages/contracts/src/modules/` and does not wait for A to write them.

### Shared API ownership

| Domain | A owns |
|---|---|
| Auth / `/me` | Identity integration, session verification, user context |
| Businesses / team | Business creation, membership, invitations, roles |
| Brain / onboarding services | Brain data, scan, AI drafts, onboarding state |
| AI | Provider gateway, credits, estimates, job status |
| Contacts | Contacts, tags, custom fields, consent, lifecycle, imports/exports |
| Approvals / activity | Approval policy, records, action gateway, audit events |
| Meta | OAuth, assets, campaigns, lead forms/webhooks, metrics |
| Dashboard data | Main dashboard aggregation, lead funnel and Meta metrics |

B owns `/media/*`, website, publishing, customer-site renderer, blog, domains, forms, WhatsApp, Email, automations and social API domains. A must provide shared storage conventions, approval APIs, contact APIs, job registry and event contracts those modules consume.

---

## 5. Event contracts A must publish

All events use a versioned envelope:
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

Required initial events:
- `lead.received` — produced by Meta and website forms; consumed by contacts, automation/messaging and dashboard.
- `contact.created`
- `contact.updated`
- `contact.stage_changed`
- `approval.requested`
- `approval.completed`
- `campaign.updated`
- `campaign.metrics_synced`
- `message.sent` / `message.delivered` (B produces; A analytics consumes)
- `post.published` (B produces; A analytics consumes)
- `blog.published` (B produces; A analytics consumes)
- `form.submitted` (B produces; A contact service consumes)

Consumers must deduplicate by event ID and safely retry.

---

## 6. Week-by-week execution plan

The sequence below is a two-developer adaptation of the V1 and Week 1–4 plans. Work in small daily slices; the week is a planning boundary, not permission to skip unfinished exit criteria.

### Week 1 — Platform foundation and shared services
**Goal:** Staging API/worker/database/Redis; an authenticated user can create a business, invite a teammate and be isolated from other tenants; the shared services every module uses exist (vault, AI layer and credits, jobs, gateway, approvals, notifications, activity log). Follows the Week 1 Backend Plan day by day.

- Day 1: Inspect repo and all project docs; pnpm monorepo, strict TS, lint/format/test, protected `main`, CI; `CLAUDE.md`; decisions D1–D7; set up the split contracts folders and multi-file Prisma schema (section 0).
- Day 2: Database foundation: Prisma, UUID v7, tenant-scoped client (`ctx.db`), schema and import guards, request/job context, row-level-security spike, seed with two test businesses.
- Day 3: Sign-in adapter (provider from D1), middleware (authenticate → requireBusiness → requirePermission), `/me`, businesses, members, roles, invitations, re-login helper.
- Day 4: Encrypted vault for connected-account tokens; platform OpenAI key in the environment; AI credits and allowance rules (`ai_usage`, `ai_feature_tiers`, 80% warning, heavy tasks blocked at 100%); usage and estimate endpoints.
- Day 5: BullMQ jobs with the outbox relay; AI provider layer (one interface, model from settings, allowance and rate-limit check, heavy-task confirmation, usage in credits, pause on OpenAI limit errors); job status endpoint; week-1 AI quality test.
- Day 6: Action gateway, approvals API (double-click safe), notifications, append-only activity log, idempotency keys.
- Day 7: Route-wide isolation suite; security pass; Render Blueprint and staging deploy; OpenAPI docs and test users for B; `docs/week-1-summary.md`.

**A deliverables:** API foundation, DB baseline, auth, roles, vault, AI layer and credits, jobs and outbox, action gateway, approvals, notifications, activity log, isolation suite, CI, staging, OpenAPI, `docs/week-1-summary.md`.

**Exit gate:** CI blocks lint/type/test/migration failures; staging API and worker run; sign-in/business/team flow works; all business tables have business scope; isolation suite passes; a test approval runs once with two approve clicks; a heavy AI task needs confirmation and is blocked at 100% of a test allowance.

### Week 2 — Brain, AI services, contacts, media contracts, shared job registry
**Goal:** User completes chat onboarding, Brain is drafted/accepted, contacts and media work, GrowSpark Facebook connection is available.

- Day 8: Business Brain schema (profile, industry, service areas, language, tone, goals, brand kit, hours, links, tracking fields); services/offers/audiences; AI draft vs accepted state; shared scheduled-task registry (`scheduleTask` helper and registry API) that every module, including B's, uses.
- Day 9: Website scan ingestion and source records; brochure extraction pipeline; Write-with-AI endpoint for Brain fields; embeddings/chunks rebuilt from accepted Brain content.
- Day 10: Chat onboarding state APIs, ordered steps, confirmation semantics; AI fallback when provider unavailable; dashboard summary endpoint.
- Day 11: Contacts CRUD/search; tags; custom fields (text, number, date, single choice; max 50 per business); channel consent; lifecycle New/Contacted/Customer with value/Lost; duplicate flags and timeline.
- Day 12: CSV/Excel import validation/report, CSV export; shared R2 signing and key-prefix conventions (`businesses/{businessId}/…`) that B's media library uses. B builds the media library itself.
- Day 13: Meta Login for Business connector foundation; pinned Graph API version; token type/expiry/reconnect; tokens stored in the Week 1 vault; ad account/Page/Pixel listing.
- Day 14: Complete staging acceptance, second isolated test instance per plan, route isolation suite, Week 2 summary and API contracts.

**A deliverables:** Brain/AI/credits contracts and services, onboarding APIs, contacts, import/export, shared task registry, Meta connection backend, vault integration, event schemas.

**Exit gate:** New user onboarding and Brain work; AI drafts require acceptance; contacts and imports work; jobs are registered centrally; Facebook connection lists assets; staging isolation passes.

### Week 3 — Meta Ads P0 campaign and lead acquisition
**Goal:** GrowSpark creates and approves a lead campaign; Meta leads reach contacts within seconds.

- Day 15: Ad account health checks: currency, timezone, payment method, Page, Pixel; account/Page models and APIs.
- Day 16: Instant lead forms, privacy URL, question schema; webhook endpoint, signature verification, unique event handling; store raw payload for 30 days only.
- Day 17: Six-step campaign draft API; campaign and ad-set models; validate campaign goal (P0 lead objective), targeting, budget and timezone.
- Day 18: AI generates three ad-copy variants from Brain in selected language; audience suggestions; pre-launch checklist; monthly spend cap and daily budget-change threshold.
- Day 19: Approval-gated publish gateway; create Meta objects paused; persist each publish step; safe retry/resume/delete after partial failure; payment-method recheck before activation.
- Day 20: Campaign list/actions; pause/resume/budget edit through gateway; hourly current-day metrics and nightly seven-day resync in ad-account timezone.
- Day 21: Meta dashboard data API; live controlled GrowSpark test campaign with approved budget; verify webhook lead creates/matches contact, consent, timeline and team alert; Week 3 summary.

**A deliverables:** Meta account/lead/campaign APIs, webhook processor, AI copy service, spend guardrails, approval integration, publishing state machine, metrics sync, Meta dashboard APIs.

**Exit gate:** Test lead campaign runs; no partial campaign is activated after failure; spend limits and approvals block unsafe actions; leads reach contacts; hourly/nightly insights work.

### Week 4 — Meta completion and shared lead handoff
**Goal:** Finish Meta P0, prepare App Review, and support B's website form/lead events. The website items of the Week 4 Backend Plan (days 23–27) are built by B (section 0); A provides the shared services they use.

- Day 22: Video ad upload/processing and thumbnail selection; App Review permission inventory, reviewer instructions, test login and submission package. Submit only when Business Verification permits.
- Day 23: Confirm website/section contracts with B; support section schema review without taking ownership of B's editor/renderer.
- Day 24: Immutable site publish version and approval contract review with B; no ownership transfer of site module.
- Day 25: Contact find-or-create API for B's form endpoint (duplicate flagging, consent with exact wording, UTM source, timeline entry); event payload and idempotency.
- Day 26: Domain verification contract review; no ownership transfer of domains.
- Day 27: Form submission event contract; consent evidence, spam/rate-limit integration requirements.
- Day 28: End-to-end Meta → landing page → form/contact → event path; App Review readiness; security and staging regression.

**A deliverables:** Meta P0 complete, App Review pack, lead/form event contracts, stable contact API and event consumer.

**Exit gate:** Meta App Review submitted or ready pending Business Verification; video ads work; lead path can consume B's published form events.

### Week 5 — Contact and lead lifecycle hardening
- Day 29–30: Reconcile contacts created from Meta, web forms, WhatsApp and manual entry; duplicate matching rules.
- Day 31: Lead source/UTM attribution model and timeline consistency.
- Day 32: Segmentation query API for city, tag, source, stage and last activity.
- Day 33: Contact export/delete and consent audit.
- Day 34: Contact performance tests and tenant-isolation regression.
- Day 35: Publish stable contacts v1 contract and integration guide.

**Deliverables:** Reusable contact/segment APIs and reliable source attribution for B's messaging and website workflows.

### Week 6 — Approval policy for all modules, and autonomy
The approvals API, gateway, notifications and activity log already exist from Week 1. This week extends and hardens them.
- Day 36: Central approval policy covering every V1 plan 9.7 action across modules: new ad launch, budget increase beyond limit, broadcasts, live changes, new website/domain publish, connected-account changes.
- Day 37: Register B's action types (website publish, domain live, broadcasts, social live changes) in the action registry with B.
- Day 38: Notification types for B's modules; optional email alert that links into the app.
- Day 39: Activity log filters across all modules.
- Day 40: Manual/Assist/Autopilot enforcement and the global AI pause switch.
- Day 41: Approval idempotency, expiry and race-condition tests across modules.
- Day 42: End-to-end approval tests with B's website, messaging and social requests.

**Deliverables:** One approval policy for every module, autonomy enforcement, global AI pause.

### Week 7 — Instant lead response event infrastructure
- Day 43: Consumer-side (inbox) deduplication for `lead.received` on top of the Week 1 outbox; event versioning.
- Day 44: Approved-template eligibility contract and consent checks.
- Day 45: Retry/dead-letter policy, event deduplication and observability.
- Day 46: Team call-reminder notification contract.
- Day 47: End-to-end tests using a fake messaging provider while B builds WhatsApp.
- Day 48–49: Integrate with B's WhatsApp/email implementation when available.

**Deliverables:** Reliable lead-response trigger and team notification without implementing B's messaging product.

### Week 8 — Analytics and dashboard aggregation
- Day 50: Shared metric definitions and currency/timezone rules.
- Day 51: Meta spend, impressions, reach, clicks, CTR, CPM, leads, CPL, frequency aggregation.
- Day 52: Lead funnel: source → lead → contacted → customer and customer value.
- Day 53: Main dashboard aggregation API.
- Day 54: Module metric ingestion contracts for website/blog, messaging and social.
- Day 55: Date range, comparison and pagination/performance.
- Day 56: Main dashboard screen (P0) in `apps/web`: headline numbers, funnel, per-module cards, leads by source, action area; validate values against provider/source records.

**Deliverables:** Main dashboard data APIs and screen, Meta dashboard data, lead-to-customer attribution.

### Week 9 — Cross-module integration support
- Review B's API contracts and event producers.
- Integrate form submissions to contacts.
- Integrate WhatsApp lead-response consumer.
- Ingest message and social/blog publishing events for analytics.
- Verify approval flows for broadcasts, live website/domain and social actions.
- Verify shared job registry is used by all B-owned scheduled workflows.
- Publish integration report and unresolved contract issues.

### Week 10 — Stabilization and release hardening
- Tenant-isolation audit across every A-owned route.
- Meta token expiry/reconnect and webhook replay tests.
- AI credit allowance, heavy-task blocking and provider outage tests.
- Campaign spend guardrail and partial-publish failure tests.
- Approval authorization and audit-log tests.
- Data export/delete verification.
- Database migration and backup/restore rehearsal.
- Production secrets and environment audit.

### Weeks 11–12 — Full-system QA with B
- Run complete end-to-end workflows.
- Fix defects in A-owned modules.
- Verify analytics against actual module events.
- Load test contacts, webhooks, queues and dashboard aggregation.
- Verify monitoring, alerts, worker retry and dead-letter handling.
- No new P1/P2 features.

### Weeks 13–14 — Production and GrowSpark launch
- Production deployment and migrations.
- Verify production Meta app permissions and account connection.
- Verify controlled campaign and spend caps.
- Verify live contact and attribution flow.
- Verify production backups, rollback, logging and incident procedures.
- Sign off only with evidence from production-like tests.

### Week 15 — Contingency
Reserved for external approval delays, integration defects and release blockers. Do not use for scope expansion.

---

## 7. A-owned API endpoint inventory

Exact paths must follow the approved contracts; this is the ownership inventory, not permission to invent incompatible routes.

| Domain | Required capabilities |
|---|---|
| Auth / `/me` | Session validation, current user |
| Businesses / team | Create business, membership, invitations, roles, settings |
| Brain | Read/update Brain, AI draft, accept/reject, source scan, embeddings |
| Onboarding | Start/resume steps, scan status, confirmation, completion |
| AI | Provider layer (the only OpenAI caller), usage, estimates, job status, credits, limits, global pause |
| Contacts | CRUD, search, filters, tags, custom fields, consent, lifecycle, timeline, duplicates |
| Imports/exports | CSV/Excel import, validation report, export |
| Approvals | Pending list, approve/reject, policy evaluation, action gateway |
| Activity/notifications | Activity feed, filters, unread count, mark read |
| Meta connections | OAuth start/callback, accounts, Pages, Pixels, health, reconnect |
| Meta lead forms | Create/list forms, webhook processing, lead inbox |
| Meta campaigns | Draft steps, validate, submit, publish, pause, resume, budget update |
| Meta insights | Sync status, metrics, campaign reporting |
| Dashboard | Main KPI aggregation, lead funnel, Meta module metrics; main dashboard screen from Week 5 |

---

## 8. Database ownership

A owns these business-scoped models (actual model names must be reconciled with existing schema before implementation):

- User, Business, Membership, Invitation, Role/Permission
- BusinessBrain, BrainService, BrainOffer, BrainAudience, BrainSource, BrainChunk
- AIUsage, AICreditLedger, AIJob
- ScheduledTask registry and job metadata
- Contact, ContactTag, ContactCustomField, ContactConsent, ContactTimeline, ContactSegment
- ImportJob, ImportRow/ImportError
- Approval, ApprovalAction, ActivityLog, Notification
- Secret/Connection vault metadata
- MetaAdAccount, MetaPage, MetaLeadForm, MetaLead, WebhookEvent
- CampaignDraft, Campaign, AdSet, Ad, AdCreative, AdMetricDaily
- Domain events/outbox/inbox records where shared infrastructure requires them

B owns website/blog/domain, media, WhatsApp/email, automation-definition and social-post/account models. Agree before shared migrations.

---

## 9. Definition of done for every A-owned feature

- [ ] Requirements mapped to P0 source feature
- [ ] Contract published in `packages/contracts/src/shared/` before consumer integration
- [ ] Response format matches section 4 (no second format)
- [ ] Database migration reviewed
- [ ] Tenant and role authorization tested
- [ ] Zod validation and consistent errors
- [ ] Idempotency/retry for external side effects
- [ ] Activity/approval policy applied where required
- [ ] Unit and integration tests pass
- [ ] E2E test covers user-visible workflow
- [ ] OpenAPI and event docs updated
- [ ] Staging evidence attached to PR
- [ ] No secrets in browser, logs or error output

---

## 10. Claude Code session prompt

Paste at the start of each A session:

> You are Developer A, owner of Platform, Business Brain/AI, Contacts/Leads, Meta Ads, shared Approval/Activity/Notification services, and analytics aggregation. Read `CLAUDE.md`, `docs/V1-Project-Plan.pdf`, the relevant Week Backend Plan, `docs/DEV-A-EXECUTION-PLAN.md` (section 0 first), current decisions and sprint status. Inspect the repository before changing files. Work only on the assigned task and owned paths. Publish/update contracts before implementation is consumed by B. Do not implement B-owned Website/Blog (including the website backend and `apps/sites`), WhatsApp/Email, Social or media-library features, and do not edit B's schema files or module contracts. Keep P0 scope only. Implement one task at a time, run relevant tests, show changed files and evidence, update the task status, and stop for review. Never claim completion without test output and staging evidence.

---

## 11. Daily handoff template

```md
## Developer A — Daily Handoff
Date:
Task / issue:
Status: Backlog | In Progress | Blocked | Review | Done
Files changed:
API contracts added/changed:
DB migrations:
Events produced/consumed:
Tests run + results:
Staging evidence:
Dependency for Developer B:
Blockers / decisions needed:
Next task:
```
