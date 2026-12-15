# D6: ID format

**Status:** Decided, 15 Dec 2026. **Implementation:** day 2.

**Decision:** UUID v7 for every record, never sequential IDs.

**Why:** time-ordered UUIDs index well and are globally unique, so the 5–6 client databases can
merge into the SaaS later without clashes (V1 plan 9.4).

**Day 2 check:** use Prisma's built-in v7 default if the installed Prisma version supports it;
otherwise generate v7 IDs in the app. Record which one was used here.
