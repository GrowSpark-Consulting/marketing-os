-- Day 7, D10: lock Supabase's Data API roles out of our tables.
--
-- Supabase grants its Data API roles (anon, authenticated, service_role) every privilege on new tables
-- in the public schema. We never use the Data API (it is switched off; the browser never talks to the
-- database, D8), so those grants only matter if it is ever switched back on. Revoke them now, and
-- change the default privileges of the role that runs our migrations so future tables get none.
--
-- Tenant isolation is NOT done here: the tenant-scoped client stays the enforced layer (D10).
--
-- Guarded: the roles exist only on Supabase, so this is a no-op locally and in CI.
DO $$
DECLARE
  data_api_role text;
BEGIN
  FOREACH data_api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = data_api_role) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', data_api_role);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', data_api_role);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', data_api_role);
      -- Default privileges of the current role (the one that runs migrations and creates tables).
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', data_api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', data_api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', data_api_role);
    END IF;
  END LOOP;
END
$$;
