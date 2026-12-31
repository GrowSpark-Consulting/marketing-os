# D49: Scheduled tasks come back after Redis was lost

**Date:** 31 Dec 2026. **Extends:** D14 (jobs), D36 (the hourly pass). **Rule 8:** one more narrow read across businesses, approved with
this decision. **Code:** `apps/worker/src/task-recovery.ts`, `packages/db/src/task-recovery.ts`, `requeueLostRun` in
`packages/queue/src/schedule.ts`.

## Problem

A scheduled task is a row in the database and a waiting job in Redis. When Redis is emptied or replaced, for example after a restore, the
rows still say "scheduled" and nothing ever runs: planned campaign starts, the check for leads, clean-ups.

## Decision

1. **When a worker starts and every hour**, each task that waits for a run is looked up in Redis. A task without its job gets a new one for
   the same time. When that time has passed, it runs now, once.
2. **Never twice.** The row names the one job that may run the task (D14). The pass changes that name only while it is still the one it looked
   up. Of two workers one succeeds; a lost job that turns up again is refused; a task that was paused, moved or started meanwhile is left alone.
3. A job that **failed before it could start its task** counts as missing. A job still waiting in the outbox does not.
4. **Paused tasks have no job on purpose** and stay paused. Resuming queues one, as always.
5. **The read across businesses** (`@marketing-os/db/task-recovery`, worker only) gives task ID, business ID, job name and job ID, never a title
   or a payload. Everything else happens in the business's own context. Tasks of a suspended or deleted business are not read.
6. Logs hold counts only: how many were looked at, queued again, or could not be.
7. While Redis cannot be reached, the pass ends and changes nothing.

## Consequences

- After a long outage everything overdue runs at once, in the order of the queues. After a restore, read
  `docs/ops/backup-and-restore.md`, section 4, first.
- **Not covered:** a task that was **running** when Redis was lost. Half of its work may be done, so it is not started again by itself. Jobs that
  are not scheduled tasks and had left the outbox are not covered either.
