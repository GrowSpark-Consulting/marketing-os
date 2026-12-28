# apps/web

The Marketing OS web app: Next.js 16 (App Router), React 19, TypeScript strict, Tailwind CSS 4.

Owner: Developer B (see `docs/DEV-A-EXECUTION-PLAN.md` and `docs/DEV-B-EXECUTION-PLAN.md`, section 0).
The web app builds against the shared Zod contracts in `packages/contracts` and the API conventions in `CLAUDE.md`.
This folder is excluded from the root ESLint and Prettier config; it has its own (`eslint.config.js`, `.prettierignore`).

## Install

Node 24 and pnpm 11 (see the root `README.md`). From the repository root:

```sh
pnpm install
```

There is one lockfile for the whole workspace. Add packages only to this app:
`pnpm --filter @marketing-os/web add <package>` (or `add -D` for dev tools).

## Run

From the repository root:

| Command                                        | What it does                                         |
| ---------------------------------------------- | ---------------------------------------------------- |
| `pnpm --filter @marketing-os/web dev`          | Development server on http://localhost:3000          |
| `pnpm --filter @marketing-os/web build`        | Production build                                     |
| `pnpm --filter @marketing-os/web start`        | Serve the production build on port 3000              |
| `pnpm --filter @marketing-os/web typecheck`    | Generate route types, then `tsc --noEmit`            |
| `pnpm --filter @marketing-os/web lint`         | ESLint (TypeScript strict, Next.js, React Hooks)     |
| `pnpm --filter @marketing-os/web format:check` | Prettier check (`format` to write)                   |
| `pnpm --filter @marketing-os/web test:e2e`     | Playwright staging smoke tests (`e2e/smoke.spec.ts`) |
| `pnpm --filter @marketing-os/web test`         | Vitest (mock API handlers against the contracts)     |

The root `pnpm typecheck` and `pnpm build` include this app. The root `pnpm lint` and
`pnpm format:check` do not (the root config ignores `apps/web`); run the two commands above
until CI is updated.

`dev` and `build` first build `packages/contracts` (its `dist/` is what the bundler loads: Turbopack
cannot follow the contracts' NodeNext `.js` imports to their `.ts` source). Type-checking uses the
contracts' source, so a contract change breaks `typecheck` straight away. After changing a contract
while `dev` is running, restart `dev`.

## Environment

Copy `.env.example` to `.env.local` in this folder:

| Variable                             | What it is                                                             |
| ------------------------------------ | ---------------------------------------------------------------------- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`  | Clerk publishable key (same instance as the API's `CLERK_*` keys)      |
| `CLERK_SECRET_KEY`                   | Clerk secret key, server only                                          |
| `NEXT_PUBLIC_CLERK_KEYLESS_DISABLED` | `1`: never let Clerk create a temporary instance when keys are missing |
| `NEXT_PUBLIC_API_URL`                | API origin, default `http://localhost:4000`                            |
| `NEXT_PUBLIC_API_MOCKS`              | Mock groups to serve from the browser (e.g. `accounts`); empty: none   |

Without the Clerk keys every page answers 500 ("Clerk keys are missing from your environment").

The API runs separately (`pnpm dev` at the root, port 4000). Its `CORS_ORIGINS` already allows
http://localhost:3000.

## Mock API (MSW)

Screens can run against a mock API built from the same contracts (Frontend Plan, "Working rules"),
so a screen can be built before Dev A's endpoint exists. Set `NEXT_PUBLIC_API_MOCKS` to a
comma-separated list of groups and restart `dev`:

| Group      | Routes                                                                  |
| ---------- | ----------------------------------------------------------------------- |
| `accounts` | `/me`, businesses, members, invitations (`packages/contracts` accounts) |
| `ai`       | AI usage, estimate, reminders, AI test, job status (needs `accounts`)   |

- Requests a group does not cover go to the real API, so mocked and real screens work side by side.
  When Dev A merges an endpoint, remove its group to switch those screens to the real API.
- Mocks run only in development (`next dev`); a production build never loads them.
- Sign-in still uses Clerk. The mock accepts any session token and treats you as the seeded user
  "You (mock)"; it reads the token's `fva` claim, so ownership changes ask for re-verification as
  the real API does.
- Seed data: Sunrise Dental (you are Owner), Green Leaf Café (Admin), Metro Fitness (Viewer), and
  an invitation for you to Lotus Yoga Studio. Invitation links are logged to the browser console,
  as the API's local email sender logs them.
- AI seed: a 1,000-credit monthly allowance; Sunrise Dental at 82% (warning), Green Leaf Café at
  103% (reached, heavy tasks blocked), Metro Fitness at 0. The AI test job is queued for about 1.5
  seconds, runs for about 2.5 seconds, then completes and uses 1 credit. Set
  `NEXT_PUBLIC_MOCK_AI_PAUSED=1` to see the "AI is paused" state.
- Campaigns: publishing is switched off, as in the real API for now, so a submitted campaign ends as
  "Publishing is off". Set `NEXT_PUBLIC_MOCK_PUBLISHING=1` to see the whole publish. Nothing reaches
  Facebook either way.
- Data lives in the tab's sessionStorage (`mos.mock-db`); remove that key and reload to reset.
- Every mock response is parsed with its contract schema before it is sent, and
  `src/mocks/accounts.test.ts` and `src/mocks/ai.test.ts` check each handler through the real API client.
- Known difference: the mocks replay the first response for a repeated `Idempotency-Key` (the
  API convention in `CLAUDE.md`), but the real API does not honour the header yet: it accepts it
  and ignores it. There, a repeated invite gets 409 `invitation_pending` and a repeated accept gets
  409 `invitation_used` instead of the first response, and a repeated create-business creates a
  second business. Do not rely on replay behaviour
  until Dev A ships idempotency keys (Week 1 plan, day 6).
- `public/mockServiceWorker.js` is generated by `msw init`; do not edit it. After upgrading msw,
  run `pnpm exec msw init` in this folder.

## Routes

| Route                           | What it is                                                                | Sign-in |
| ------------------------------- | ------------------------------------------------------------------------- | ------- |
| `/`                             | Opens the user's first business, or "Create a business" if they have none | Yes     |
| `/sign-in`, `/sign-up`          | Clerk sign-in and sign-up                                                 | No      |
| `/businesses/new`               | Create a business (the user becomes its Owner)                            | Yes     |
| `/b/{businessId}`               | Business home: the six modules, "coming soon"                             | Yes     |
| `/b/{businessId}/settings`      | Business settings: name, timezone, currency, language (Owner, Admin)      | Yes     |
| `/b/{businessId}/settings/team` | Members and roles, remove member, invite, pending invitations             | Yes     |
| `/invitations/accept#token=…`   | Accept an invitation (token read in the browser only)                     | Asks    |
| `/design`                       | Component review surface: every base component and its states             | No      |

The business ID comes only from the URL (D5). A business the user cannot open shows the same
neutral "no access" page whether it exists or not, with the business switcher.

### Rules the screens follow

- **API client** (`src/lib/api`): every call sends the Clerk session token, checks the response
  against the contract schema and turns errors into `ApiRequestError` (`code`, `details`,
  `requestId`). Create and send actions send an `Idempotency-Key`; a retry of the same action
  reuses it, and buttons are disabled while a request runs.
- **Re-login** (D1, CLAUDE.md rule 12): actions wrapped in `useReverifiedAction` open Clerk's
  re-verification dialog on `403` with `details.reason = "reauth_required"` and then retry the
  same request once. Used for role changes, removing members and invitations (ownership changes
  and Owner invitations need it).
- **Invitation token**: read from the URL fragment in the browser only (the page is not
  server-rendered), removed from the address bar, and kept in `sessionStorage` while the user
  signs in, so it never appears in a sign-in redirect URL. Accepting needs a click.
- **Roles** (D2): buttons are hidden by role for comfort only; the API is the real check.

## Structure

```
src/
  app/
    layout.tsx           Root layout: ClerkProvider, global CSS, ToastProvider, metadata (noindex)
    globals.css          Design tokens (Tailwind @theme) and base styles
    page.tsx             Signed-in entry point (redirects to a business)
    b/[businessId]/      Business pages: home, settings, settings/team
    businesses/new/      Create a business
    invitations/accept/  Accept an invitation (client-only)
    sign-in/, sign-up/   Clerk pages
    design/              Component review surface (page, client demos, sample data)
  components/
    business/            Business frame, context, switcher, navigation, form fields
    shell/               App shell (top bar, sidebar, mobile menu, skip link)
    ui/                  Base components, exported from components/ui/index.ts
  config/modules.ts      The six modules in priority order
  lib/api/               API client, endpoints, errors, hooks (useApi, useReverifiedAction …)
  mocks/                 Mock API (MSW): seed data, handlers per contract group, browser start-up
  lib/format.ts          Role labels, grantable roles, dates in the business timezone
  lib/cx.ts              Class-name join helper
  proxy.ts               Clerk session handling (sign-in is checked in pages with auth.protect())
```

### Base components (`src/components/ui`)

| Component                                                                                  | Notes                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button`                                                                                   | primary, secondary, subtle, danger; sm, md, lg; `type="button"` by default                                                                                            |
| `TextField`                                                                                | Label, hint, error (`aria-invalid`, `aria-describedby`), required marker                                                                                              |
| `Select`                                                                                   | Native `<select>`, same field wiring as TextField; optional placeholder option                                                                                        |
| `Chip`, `ChipGroup`                                                                        | Static, selectable (`aria-pressed`), removable (focus moves to the next chip), or both; controlled                                                                    |
| `Card`, `CardHeader`                                                                       | White surface on the grey canvas, separated by elevation                                                                                                              |
| `Badge`                                                                                    | neutral, brand, success, warning, danger; status always has text                                                                                                      |
| `PageHeader`                                                                               | The page's `h1`, description and actions                                                                                                                              |
| `Table`, `TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableCell`, `TableEmptyRow` | Captioned; scrolls sideways in its own focusable region on narrow screens; `align="end"` for numbers                                                                  |
| `Modal`                                                                                    | Native `<dialog>` + `showModal()`; controlled (`open`, `onOpenChange`); Escape, backdrop and close button; focus goes to `[data-autofocus]` and returns to the opener |
| `ToastProvider`, `useToast`                                                                | `show({ title, description, variant, duration })`; info, success, warning, danger; danger stays until dismissed; pauses on hover/focus; polite live region            |
| `EmptyState`                                                                               | Icon, title, description, optional action                                                                                                                             |
| `Skeleton`, `SkeletonText`, `SkeletonGroup`                                                | Placeholders hidden from screen readers; the group announces "Loading…" once                                                                                          |
| Icons                                                                                      | Small inline SVGs used by the components (`DismissIcon`, `InboxIcon`, …); no icon library                                                                             |

`field.tsx` holds the label/hint/error wiring shared by `TextField` and `Select`; it is internal
and not exported from the index.

Conventions: components accept `className` to **add** layout classes (margins, widths). It does
not reliably override a component's own utilities, because Tailwind orders classes by its
stylesheet, not by the order in `className`. Add a variant prop instead of overriding.

Known limitation: while a `Modal` is open the rest of the page is inert, so a toast shown at
that moment is visible behind the backdrop but can be dismissed only after the dialog closes.

## Design tokens

All colours, type sizes, radii and shadows are in `src/app/globals.css` (`@theme`). Tailwind's
default palette is switched off, so components use semantic tokens only (`bg-surface`,
`text-fg-muted`, `border-stroke`, `bg-brand` …).

The values come from the Marketing OS V3.2 Figma design system (Fluent 2-inspired; frames at
1440 / 1024 / 390). [`docs/design-system.md`](docs/design-system.md) maps each Figma value to its
CSS variable and component, and marks every value that could not be confirmed in Figma
(unverified states such as hover and pressed) or that deviates for contrast (`brand-fg`,
`danger-fg`). Toasts are dark (`bg-dark`), as in the Figma Toast component. Use the token
names; don't add hex values in components.
