# D9: SERVICE_UNAVAILABLE error code

**Status:** Decided, 15 Dec 2026 (Nithisha). **Extends:** the error codes in the Week 1 plan
(section 5) and `docs/DEV-A-EXECUTION-PLAN.md` section 4.

**Decision:** add `SERVICE_UNAVAILABLE` (HTTP 503) to the one error format.

- Use it for any temporary dependency outage: PostgreSQL, Redis, OpenAI, Meta and other providers.
  The client may retry later.
- `INTERNAL` (500) stays for bugs and unexpected errors.
- `GET /api/v1/ready` returns 503 `SERVICE_UNAVAILABLE` with `details.checks` when the database or
  Redis is unreachable.

**Where:** `ERROR_CODES` in `packages/contracts/src/shared/api.ts`, `ServiceUnavailableError` in
`packages/core`, and the error-code list in `CLAUDE.md`. The PDF plans and the DEV-A and DEV-B plan
files are source documents and are not edited; this record overrides their code lists.
