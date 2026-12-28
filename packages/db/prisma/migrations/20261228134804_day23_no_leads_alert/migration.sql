-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "running_since" TIMESTAMPTZ(3);

-- Hand-written (D30, day 23): data (CLAUDE.md rule 7).
-- Campaigns that run now: since they were switched on, as far as we know.
UPDATE "campaigns" SET "running_since" = "activated_at" WHERE "status" = 'active';

-- After how many hours without a lead Owners and Admins are told: new businesses get the platform's default,
-- the others the same row (as day 21's migration).
INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  ('01a2bce8-863c-7319-8657-29f52959d93c', 'business.default_settings',
   '{"ads.no_leads_alert": {"hours": 24}}')
ON CONFLICT ("key") DO UPDATE
  SET "value" = EXCLUDED."value" || "platform_settings"."value", "updated_at" = CURRENT_TIMESTAMP
  WHERE jsonb_typeof("platform_settings"."value") = 'object';
INSERT INTO "business_settings" ("id", "business_id", "key", "value")
SELECT
  encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
        PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
        FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid,
  b."id", 'ads.no_leads_alert', '{"hours": 24}'::jsonb
FROM "businesses" b
ON CONFLICT ("business_id", "key") DO NOTHING;
