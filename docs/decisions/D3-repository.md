# D3: Repository

**Status:** Decided, 15 Dec 2026.

**Decision:** one private monorepo for backend and frontend (shared API contract):
`GrowSpark-Consulting/marketing-os` on GitHub, pnpm workspaces.

**Branch protection:** not available. The repository is private on GitHub's free plan, where
branch protection rules and rulesets cannot be enforced. Instead:

- Merge to `main` only through a pull request with green CI (rule 24 in `CLAUDE.md`).
- Never push directly to `main`; never force-push `main`.
- Revisit if the organisation moves to a paid GitHub plan: then require the CI check and block force pushes.

**Ownership:** split by folder, as in `docs/DEV-A-EXECUTION-PLAN.md` section 0 (Dev B owns
`apps/web` and `apps/sites`; contracts and Prisma schema files are split by owner).
