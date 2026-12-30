# D43: Consumers of domain events: once, again later, or set aside

**Date:** 30 Dec 2026 (Week 7). **Plan:** V1 3.1, 9.6. **Extends:** D14 (jobs, outbox), D24 (events).
**Code:** `packages/queue/src/events.ts`, `event-report.ts`; table `event_deliveries`. **How to use it:** `docs/events/README.md`.

## Decision

1. One event, one row per consumer (`event_deliveries`, unique per business, consumer and event ID). That row is the consumer's
   inbox. The same event again finds the row and is ignored. Each consumer succeeds and fails by itself.
2. **Versions.** An event on its way is checked for its envelope only; each consumer names the versions it knows. An unknown
   version is `parked` with a warning in the log. Nothing crashes, and it can be delivered after the next deployment.
3. **Again later.** A failed consumer is tried again after 5 s, 15 s, 1 min, 5 min, 15 min, 1 h and 3 h: eight tries in about
   four and a half hours. The first tries are close together because a new lead is waiting. An error that cannot go away by
   itself (a 4xx) is not tried again.
4. **Set aside.** After the last try the delivery is `dead`: an error in the log, one report to Sentry, and
   `pnpm events:failed --business <id>` lists it. With `--retry` it is delivered again.
5. The jobs themselves have 10 tries (about 17 minutes) instead of 5 (30 seconds), so that a short outage of the database does
   not lose an event. A delivery that got stuck anyway is listed and delivered by the same command.
6. **Counts** (delivered, tried again, dead, parked, waiting) per event type and consumer come from the same rows, per business.
   Every outcome is also one log line with `eventType`, `consumer` and `outcome`, for counts over all businesses.

At least once, not exactly once: when the process stops between a consumer's work and our note of it, the consumer runs again.
So each consumer must be able to repeat its work.

## Not done

- **One list for all businesses.** It would be a new read across businesses, which needs an approval (CLAUDE.md rule 8). The
  command works for one business; which business it is, is in the log line and in Sentry.
- Old rows are not deleted yet. They hold IDs only.
