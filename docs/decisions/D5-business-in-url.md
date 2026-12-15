# D5: How the API knows the business

**Status:** Decided, 15 Dec 2026.

**Decision:** the business ID is in the URL: `/api/v1/businesses/{businessId}/…`. On every request
it is checked against the signed-in user's active membership.

**Consequences**

- A business ID in a request body, header or browser storage is never trusted.
- If the user is not a member of `{businessId}`, the API returns `404 NOT_FOUND` with no data, never
  403 (`CLAUDE.md` rule 4). The frontend shows a neutral "no access" page and the business switcher.
- Middleware order (day 3): `authenticate` → `requireBusiness` → `requirePermission(name)`.
