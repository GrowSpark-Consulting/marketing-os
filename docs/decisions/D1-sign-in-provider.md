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
