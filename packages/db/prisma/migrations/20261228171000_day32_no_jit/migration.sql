-- PostgreSQL's JIT compiler costs 200 to 300 ms per query once the planner's estimate is high, which a segment with an
-- "or" always is, for a query that then runs in 100 ms (D35). It helps long reports; the app has none. Off for the
-- role that runs the migrations and the app, in this database only. New connections get it; undo with RESET jit.
DO $$
BEGIN
  EXECUTE format('ALTER ROLE %I IN DATABASE %I SET jit = off', current_user, current_database());
END
$$;
