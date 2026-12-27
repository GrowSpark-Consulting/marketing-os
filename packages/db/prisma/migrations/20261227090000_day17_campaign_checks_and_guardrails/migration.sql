-- Day 17 (Week 3 plan; D26, D27). Hand-written: CHECK constraints Prisma cannot express, and the
-- spend guardrail defaults as data (CLAUDE.md rule 7).

ALTER TABLE "campaign_drafts" ADD CONSTRAINT "campaign_drafts_json_check"
  CHECK (jsonb_typeof("steps") = 'object' AND jsonb_typeof("validation") = 'object');
ALTER TABLE "campaign_drafts" ADD CONSTRAINT "campaign_drafts_ad_account_check"
  CHECK ("ad_account_external_id" ~ '^[0-9]+$' AND "ad_account_currency" ~ '^[A-Z]{3}$');
ALTER TABLE "campaign_drafts" ADD CONSTRAINT "campaign_drafts_version_check"
  CHECK ("version" >= 1 AND "schema_version" >= 1);

-- Spend guardrails (D27; Raja to confirm the numbers). Every new business starts with these rows in
-- business_settings; the monthly ad spend cap has no default (it must be set before the first
-- publish). A default someone already set is kept.
INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  ('01a2b6b7-9fab-717e-b72a-bc4607293f88', 'business.default_settings',
   '{"ads.daily_budget_change_limit_percent": 20, "ads.assist_changes_need_approval": true}')
ON CONFLICT ("key") DO UPDATE
  SET "value" = EXCLUDED."value" || "platform_settings"."value", "updated_at" = CURRENT_TIMESTAMP
  WHERE jsonb_typeof("platform_settings"."value") = 'object';

-- The same rows for the businesses that exist already. IDs are UUID v7 (rule 5), built here because
-- PostgreSQL 17 has no uuidv7(): 48 bits of the time in milliseconds, then version 7 and random bits.
INSERT INTO "business_settings" ("id", "business_id", "key", "value")
SELECT
  encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
        PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
        FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid,
  b."id", d."key", d."value"
FROM "businesses" b
CROSS JOIN (VALUES
  ('ads.daily_budget_change_limit_percent', '20'::jsonb),
  ('ads.assist_changes_need_approval', 'true'::jsonb)
) AS d("key", "value")
ON CONFLICT ("business_id", "key") DO NOTHING;
