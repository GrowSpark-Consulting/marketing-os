# D1: Sign-in provider

**Status:** Decided, 15 Dec 2026. **Wiring:** day 3.

**Decision:** Clerk.

**Context (Week 1 plan, section 3):** the provider must verify sessions in an Express API, support
multi-factor login, support step-up re-login for sensitive actions (connected-account changes,
deleting a business) and fit the budget at 5–6 client instances.

**Consequences**

- Clerk only proves who the user is. Our database owns users, businesses, memberships and roles,
  so the provider can be swapped later.
- The frontend sends `Authorization: Bearer <Clerk session token>` on every request.
- Only `packages/core`'s sign-in adapter (`verifySession(token)`) knows we use Clerk; a test
  implementation exists for tests (day 3).
- Day 3 confirms which Clerk session field gives "time of last login" for `requireRecentLogin(10 minutes)`.

## Day 3 findings (16 Dec 2026, `@clerk/backend` 3.39.0, current Clerk docs)

- **Verification:** `verifyToken` from `@clerk/backend` (the package-root export throws on an invalid
  token). Networkless when `CLERK_JWT_KEY` (the instance's PEM public key) is set; otherwise it
  fetches and caches the JWKS with `CLERK_SECRET_KEY`. `authorizedParties` = our CORS origins.
  We do not use `@clerk/express`: its middleware would spread Clerk through the app.
- **Time of last login:** Clerk has no "signed in at" claim; `iat` is not it (tokens refresh about
  every 60 seconds). The `fva` claim (factor verification age) is `[minutes since first factor,
minutes since second factor]`, `-1` = never; Clerk's own reverification uses it. Our
  `lastSignInAt` = `iat` − the most recent factor age. Precision about one minute. The claim is
  marked experimental in the SDK types: if Clerk removes it, `lastSignInAt` becomes `null` and
  `requireRecentLogin` refuses (fails closed).
- **Step-up in the web app:** on `403` with `details.reason = "reauth_required"`, Developer B uses
  Clerk's reverification flow (`useReverification`) and retries the request. Clerk's
  reverification window (Dashboard > Sessions) should stay at its 10-minute default.
- **Email and name:** default session tokens carry neither. The adapter reads the user's **verified**
  primary email and full name from the Backend API (`users.getUser`), cached 5 minutes per user.
  An unverified primary email is refused (401, `email_not_verified`), because invitations match on
  the email.
- **Session status:** a token with `sts: "pending"` is refused.
- **Authorized party (`azp`):** Clerk sets `azp` from the Origin of the browser request that minted
  the token, and `verifyToken` refuses a token without `azp` when `authorizedParties` is set. A
  session created with the Backend API (`sessions.createSession` + `getToken`) therefore has no
  `azp` and is refused by the API, as intended. `pnpm auth:clerk-check --user-id` requires that
  refusal, then checks the rest with a check-only adapter; `CLERK_CHECK_TOKEN` (a browser token)
  gets the full check (found 16 Dec 2026).
- **Enforced:** only `packages/core/src/sign-in/` may import `@clerk/*` (ESLint).
