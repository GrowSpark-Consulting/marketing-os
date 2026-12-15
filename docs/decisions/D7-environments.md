# D7: Environments

**Status:** Decided, 15 Dec 2026.

**Decision:** three environments: `local`, `staging`, `production` (`APP_ENV`). Each client
instance later gets its own `production` copy from the same deployment blueprint.

**Consequences**

- Each environment has its own database, Redis, master encryption keys and OpenAI project and key.
- Environment files hold only platform config (`CLAUDE.md` rule 6). Secret values are entered in the
  hosting dashboards, never committed; only `.env.example` is in the repository.
- `local` runs PostgreSQL and Redis in Docker (`infra/docker-compose.yml`).
