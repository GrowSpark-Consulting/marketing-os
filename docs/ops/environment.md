# Environment variables

Written on 31 Dec 2026 (Week 10) by Developer A, for whoever sets up or repairs a deployment. It lists **every** variable:
what it is for, where it is entered and who does it. Explanations and formats: `.env.example`. A test fails when a variable in
`.env.example` or `infra/render.yaml` is missing here (`packages/core/src/environment-doc.test.ts`).

- **Platform** (P): the same for every deployment. **Instance** (I): a value of its own for every deployment and environment.
- **Secret** (S): only in the hosting dashboard and the team password manager. Never in the repository, a chat or a ticket.
- "Render" means the Environment tab of **both** the API and the worker, with the same value, unless the table says otherwise.
- A client's own accounts (Facebook, Google, …) are never here: they are in the database, encrypted.
- Developer A enters everything below, unless a name is given. Who may log in to which dashboard: decided by Raja.

## API and worker

| Variable                       | For                                                           | P/I | Secret | Where, and who gets the value                                       | If it is missing outside local                                    |
| ------------------------------ | ------------------------------------------------------------- | --- | ------ | ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `APP_ENV`                      | `staging` or `production`                                     | I   |        | `infra/render.yaml`                                                 | Counts as local: **always set it**                                |
| `NODE_ENV`                     | `production` on every server                                  | P   |        | `infra/render.yaml`                                                 | Does not start                                                    |
| `LOG_LEVEL`                    | `info`                                                        | P   |        | `infra/render.yaml`                                                 | `info`                                                            |
| `TRUST_PROXY_HOPS`             | `1` on Render: the visitor's real IP address                  | P   |        | `infra/render.yaml`                                                 | 0: **everybody shares one rate limit**                            |
| `API_PORT`                     | `10000` on Render (API only)                                  | P   |        | `infra/render.yaml`                                                 | 4000: Render cannot reach the API                                 |
| `CORS_ORIGINS`                 | The web app's address                                         | I   |        | Render                                                              | Does not start                                                    |
| `WEB_APP_URL`                  | The web app's address, for links in emails                    | I   |        | Render                                                              | Does not start                                                    |
| `DATABASE_URL`                 | Supabase, transaction pooler                                  | I   | S      | Render; from Supabase                                               | Does not start                                                    |
| `DIRECT_URL`                   | Supabase, session pooler; for migrations only                 | I   | S      | Render; the worker only reads whether the migrations are done       | The deploy stops, the old version stays                           |
| `REDIS_URL`                    | Queues and rate limits                                        | I   | S      | Render fills it in from the Key Value service                       | Does not start                                                    |
| `VAULT_MASTER_KEYS`            | Encrypts the clients' connections                             | I   | S      | Render; made with `packages/vault/README.md`                        | Does not start. **Lost: every client reconnects**                 |
| `VAULT_ACTIVE_KEY_VERSION`     | Which of those keys is used for new values                    | I   |        | `infra/render.yaml`                                                 | Does not start                                                    |
| `CLERK_SECRET_KEY`             | Sign-in                                                       | I   | S      | Render; from Clerk                                                  | Does not start                                                    |
| `CLERK_PUBLISHABLE_KEY`        | Not needed on Render                                          | I   |        | Local `.env` only                                                   | Nothing                                                           |
| `CLERK_JWT_KEY`                | Optional: checks sign-ins without asking Clerk                | I   |        | Render, if ever wanted                                              | Clerk's keys are fetched and kept                                 |
| `EMAIL_PROVIDER`               | `resend`                                                      | P   |        | `infra/render.yaml`                                                 | Does not start                                                    |
| `EMAIL_FROM`                   | The sender's address, on our verified domain                  | I   |        | `infra/render.yaml`                                                 | Does not start                                                    |
| `RESEND_API_KEY`               | Sends our emails                                              | I   | S      | Render; from Resend                                                 | Does not start                                                    |
| `OPENAI_API_KEY`               | Our AI account; one OpenAI project per instance               | I   | S      | Render; from OpenAI                                                 | Production does not start. Staging: fake answers                  |
| `META_APP_ID`                  | Our Meta app                                                  | P   |        | Render; from the Meta app dashboard                                 | Facebook routes answer 503                                        |
| `META_APP_SECRET`              | Our Meta app; also checks its webhooks                        | P   | S      | Render; from the Meta app dashboard                                 | The same                                                          |
| `META_LOGIN_CONFIG_ID`         | The "Connect Facebook" window                                 | P   |        | Render; from the Meta app dashboard                                 | The same                                                          |
| `META_GRAPH_API_VERSION`       | Leave empty                                                   | P   |        | Nowhere                                                             | The version the code was tested with                              |
| `META_WEBHOOK_VERIFY_TOKEN`    | Meta's first call to the webhook (API only)                   | I   | S      | Render, API; also typed into the Meta app                           | Webhook set-up answers 503                                        |
| `META_PUBLISH_ENABLED`         | `true` lets campaigns go live (worker only)                   | I   |        | Render, worker, **by hand after the controlled test**               | Off: nothing is sent to Meta                                      |
| `FORWARDER_MODE`               | `off`, `hub` (GrowSpark) or `spoke` (a client)                | I   |        | Render                                                              | `off`                                                             |
| `FORWARDER_NAME`               | This deployment's short name                                  | I   |        | Render, hub and spoke                                               | Does not start as hub or spoke                                    |
| `FORWARDER_SPOKES`             | The clients the hub passes events to                          | I   |        | Render, hub                                                         | The hub passes nothing on                                         |
| `FORWARDER_SECRET_<NAME>`      | One per client, on the hub                                    | I   | S      | Render, hub                                                         | Does not start                                                    |
| `FORWARDER_HUB_URL`            | The hub's address                                             | I   |        | Render, spoke                                                       | Does not start as spoke                                           |
| `FORWARDER_SECRET`             | The same secret as on the hub                                 | I   | S      | Render, spoke                                                       | Does not start as spoke                                           |
| `STORAGE_ENDPOINT`             | Cloudflare R2                                                 | I   |        | Render; from Cloudflare. All `STORAGE_*` or none                    | File routes answer 503                                            |
| `STORAGE_REGION`               | `auto`                                                        | P   |        | `infra/render.yaml`                                                 | Does not start with the others set                                |
| `STORAGE_ACCESS_KEY_ID`        | R2 token, for the three buckets only                          | I   | S      | Render; from Cloudflare                                             | The same                                                          |
| `STORAGE_SECRET_ACCESS_KEY`    | R2 token                                                      | I   | S      | Render; from Cloudflare                                             | The same                                                          |
| `STORAGE_PRIVATE_BUCKET`       | Bucket for private files                                      | I   |        | `infra/render.yaml`                                                 | The same                                                          |
| `STORAGE_PUBLIC_BUCKET`        | Bucket for published pictures                                 | I   |        | `infra/render.yaml`                                                 | The same                                                          |
| `STORAGE_TEMP_BUCKET`          | Bucket for imports and exports                                | I   |        | `infra/render.yaml`                                                 | The same                                                          |
| `STORAGE_SITES_BUCKET`         | Bucket for published websites (day 24)                        | I   |        | Not set yet: the bucket and the renderer's read-only key come first | Publishing a website answers 503                                  |
| `SITES_PLATFORM_DOMAIN`        | Domain of the free website addresses (day 24)                 | I   |        | Not set yet                                                         | `sites.localhost`: published sites have no public address         |
| `SITES_API_ORIGIN`             | Where published websites send their forms (day 24)            | I   |        | Not set yet                                                         | `http://localhost:4000`: forms on published sites do not reach us |
| `FORMS_TOKEN_SECRET`           | Signs the start tokens of website forms (day 27)              | I   | S      | Not set yet: Render's API, 32 random characters or more             | Website forms answer 503 (locally a key of the running API)       |
| `SITES_READ_ACCESS_KEY_ID`     | The site renderer's key: reads the sites bucket only (day 25) | I   |        | Not set yet: on the renderer only, never on Render's API or worker  | Every site answers "briefly unavailable"                          |
| `SITES_READ_SECRET_ACCESS_KEY` | The same key's secret                                         | I   | S      | The same                                                            | The same                                                          |
| `SITES_ASSET_ORIGIN`           | Where site pages load our CSS and JavaScript (day 26)         | I   |        | Not set yet: the site renderer's build, on Vercel                   | Domains in folder mode show pages without styles                  |
| `VERCEL_API_TOKEN`             | Manages the sites project's domains (day 26)                  | I   | S      | Not set yet: Render, API and worker                                 | Connecting a domain answers 503                                   |
| `VERCEL_SITES_PROJECT_ID`      | The sites Vercel project (day 26)                             | I   |        | Not set yet: Render, API and worker                                 | The same                                                          |
| `VERCEL_TEAM_ID`               | Our Vercel team (day 26)                                      | I   |        | Not set yet: Render, API and worker                                 | The token's personal account is used                              |
| `STORAGE_PUBLIC_BASE_URL`      | Address of the public bucket                                  | I   |        | Render                                                              | The same                                                          |
| `SENTRY_DSN`                   | Where errors are reported                                     | I   |        | Render; from Sentry                                                 | **Starts, and nobody hears of any error**                         |
| `SENTRY_TRACES_SAMPLE_RATE`    | Leave empty (0.1)                                             | P   |        | Nowhere                                                             | 0.1                                                               |

## Web app (Vercel, Developer B)

| Variable                             | For                                     | P/I | Secret | If it is missing                              |
| ------------------------------------ | --------------------------------------- | --- | ------ | --------------------------------------------- |
| `NEXT_PUBLIC_API_URL`                | The API's address (built into the app)  | I   |        | The app calls `localhost`                     |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`  | Sign-in                                 | I   |        | No sign-in                                    |
| `CLERK_SECRET_KEY`                   | Sign-in on the web server               | I   | S      | No sign-in                                    |
| `NEXT_PUBLIC_CLERK_KEYLESS_DISABLED` | `1`                                     | P   |        | Clerk may make a temporary sign-in of its own |
| `NEXT_PUBLIC_META_APP_ID`            | Meta's payment window                   | P   |        | The billing page of Ads Manager opens instead |
| `NEXT_PUBLIC_API_MOCKS`              | Development only. **Never on a server** | P   |        | Right: real data                              |

## Only on a developer's computer

`POSTGRES_PORT`, `REDIS_PORT` and `STORAGE_PORT` (Docker); `STAGING_TEST_USERS` (also in the API Shell while seeding staging);
the `PLAYWRIGHT_*` and `E2E_*` names of `apps/web/.env.example`.

## Checked for go-live (31 Dec 2026)

- The API and the worker check everything when they start and name what is wrong, never the value. Two gaps have no such
  check, because staging may run without them: **`SENTRY_DSN`** and **`TRUST_PROXY_HOPS`**. Look at both by hand
  (`infra/new-instance.md`, step 13).
- `META_PUBLISH_ENABLED` is off everywhere until the controlled test (`docs/staging-runbook.md`, section 11).
- Changing a secret: make the new one, enter it on both services, deploy, then delete the old one. For the vault key follow
  `packages/vault/README.md` (`pnpm vault:rotate`): **never** just replace it.
