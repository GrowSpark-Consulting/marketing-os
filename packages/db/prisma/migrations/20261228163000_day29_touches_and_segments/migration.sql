-- Week 5, days 29 to 32: where contacts came from (D34) and segments (D35). Additive.
--
-- Written by hand: the backfill, the presets, the CHECK, the triggers, and DEFERRABLE on the four keys from a contact to
-- its touches (a contact and its first touch point at each other; both are written in one transaction). The backfill
-- comes before the keys and triggers, so that PostgreSQL has no pending trigger work when they are added.
-- One transaction: Prisma does not wrap a migration in one, and half a backfill would have to be cleaned up by hand.

BEGIN;

-- CreateEnum
CREATE TYPE "touch_source" AS ENUM ('meta_lead_ad', 'website_form', 'import', 'whatsapp', 'email', 'manual');

-- AlterEnum
ALTER TYPE "consent_source" ADD VALUE IF NOT EXISTS 'whatsapp';
ALTER TYPE "consent_source" ADD VALUE IF NOT EXISTS 'email';

-- AlterTable
ALTER TABLE "contacts" ADD COLUMN     "customer_first_touch_id" UUID,
ADD COLUMN     "customer_last_touch_id" UUID,
ADD COLUMN     "email_consent" "consent_status",
ADD COLUMN     "first_touch_id" UUID,
ADD COLUMN     "last_activity_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "last_touch_id" UUID,
ADD COLUMN     "whatsapp_consent" "consent_status";

-- CreateTable
CREATE TABLE "contact_touches" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "source" "touch_source" NOT NULL,
    "ref" VARCHAR(200) NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "campaign_id" UUID,
    "ad_id" UUID,
    "meta_campaign_id" VARCHAR(32),
    "meta_adset_id" VARCHAR(32),
    "meta_ad_id" VARCHAR(32),
    "utm" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_touches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_segments" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "name_key" VARCHAR(100) NOT NULL,
    "rules" JSONB NOT NULL,
    "preset_key" VARCHAR(50),
    "created_by_type" "actor_type" NOT NULL,
    "created_by_user_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "segment_snapshots" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "segment_id" UUID NOT NULL,
    "segment_name" VARCHAR(100) NOT NULL,
    "rules" JSONB NOT NULL,
    "channel" "consent_channel" NOT NULL,
    "matched_count" INTEGER NOT NULL,
    "recipient_count" INTEGER NOT NULL,
    "excluded" JSONB NOT NULL DEFAULT '{}',
    "created_by_type" "actor_type" NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "segment_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "segment_snapshot_recipients" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "segment_snapshot_recipients_pkey" PRIMARY KEY ("id")
);

-- ---- Backfill: touches from what is stored already -------------------------------------------------------------

CREATE FUNCTION pg_temp.uuid_v7() RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
        PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
        FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid
$$;

-- Meta leads. The ad knows its campaign best (as in core ownCampaignOf).
INSERT INTO "contact_touches" ("id", "business_id", "contact_id", "source", "ref", "occurred_at", "campaign_id", "ad_id",
  "meta_campaign_id", "meta_adset_id", "meta_ad_id")
SELECT pg_temp.uuid_v7(), l."business_id", l."contact_id", 'meta_lead_ad', 'lead:' || l."id", l."submitted_at",
  COALESCE(s."campaign_id", c."id"), a."id", l."meta_campaign_id", l."meta_adset_id", l."meta_ad_id"
FROM "meta_leads" l
LEFT JOIN "ads" a ON a."business_id" = l."business_id" AND a."meta_ad_id" = l."meta_ad_id"
LEFT JOIN "ad_sets" s ON s."business_id" = a."business_id" AND s."id" = a."ad_set_id"
LEFT JOIN "campaigns" c ON c."business_id" = l."business_id" AND c."meta_campaign_id" = l."meta_campaign_id"
WHERE l."contact_id" IS NOT NULL;

-- Website forms.
INSERT INTO "contact_touches" ("id", "business_id", "contact_id", "source", "ref", "occurred_at", "campaign_id", "ad_id", "utm")
SELECT pg_temp.uuid_v7(), "business_id", "contact_id", 'website_form', 'lead:' || "id", "submitted_at", "campaign_id",
  "ad_id", "utm"
FROM "website_leads";

-- Imports: every import that made or matched the contact.
INSERT INTO "contact_touches" ("id", "business_id", "contact_id", "source", "ref", "occurred_at")
SELECT pg_temp.uuid_v7(), "business_id", "contact_id", 'import', 'import:' || ("data" ->> 'importId'), min("occurred_at")
FROM "contact_events"
WHERE "data" ->> 'importId' IS NOT NULL
  AND ("type" = 'contact.imported' OR ("type" = 'contact.created' AND "data" ->> 'source' = 'import'))
GROUP BY "business_id", "contact_id", "data" ->> 'importId';

-- How the contact was first added, when no touch above says it: by hand, or a source without a record.
INSERT INTO "contact_touches" ("id", "business_id", "contact_id", "source", "ref", "occurred_at")
SELECT pg_temp.uuid_v7(), c."business_id", c."id", c."touch_source", 'contact:' || c."id", c."created_at"
FROM (
  SELECT "business_id", "id", "created_at",
    (CASE "source"::text WHEN 'form' THEN 'website_form' WHEN 'ad_lead' THEN 'meta_lead_ad' ELSE "source"::text END)
      ::"touch_source" AS "touch_source"
  FROM "contacts"
) c
WHERE NOT EXISTS (
  SELECT 1 FROM "contact_touches" t
  WHERE t."business_id" = c."business_id" AND t."contact_id" = c."id" AND t."source" = c."touch_source"
);

-- Filled first, indexed then: the look-ups below need them.
-- CreateIndex
CREATE INDEX "contact_touches_business_id_contact_id_occurred_at_idx" ON "contact_touches"("business_id", "contact_id", "occurred_at");

-- CreateIndex
CREATE INDEX "contact_touches_business_id_campaign_id_idx" ON "contact_touches"("business_id", "campaign_id");

-- CreateIndex
CREATE INDEX "contact_touches_business_id_ad_id_idx" ON "contact_touches"("business_id", "ad_id");

-- CreateIndex
CREATE UNIQUE INDEX "contact_touches_business_id_id_key" ON "contact_touches"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "contact_touches_business_id_source_ref_contact_id_key" ON "contact_touches"("business_id", "source", "ref", "contact_id");

ANALYZE "contact_touches";

UPDATE "contacts" c
SET "first_touch_id" = t."ids"[1],
    "last_touch_id" = t."ids"[cardinality(t."ids")],
    -- Credit for a sale: the first touch, and the last one before the person became a customer.
    "customer_first_touch_id" = CASE WHEN c."lead_status" = 'customer' THEN t."ids"[1] END,
    "customer_last_touch_id" = CASE WHEN c."lead_status" = 'customer' THEN COALESCE((
      SELECT b."id" FROM "contact_touches" b
      WHERE b."business_id" = c."business_id" AND b."contact_id" = c."id" AND b."occurred_at" <= c."customer_since"
      ORDER BY b."occurred_at" DESC, b."id" DESC LIMIT 1
    ), t."ids"[1]) END,
    "last_activity_at" = GREATEST(c."created_at", (
      SELECT max(o."occurred_at") FROM "contact_touches" o
      WHERE o."business_id" = c."business_id" AND o."contact_id" = c."id" AND o."source" <> 'import'
    ), (
      SELECT max(e."occurred_at") FROM "contact_events" e
      WHERE e."business_id" = c."business_id" AND e."contact_id" = c."id"
        AND e."type" IN ('note.added', 'lead_status.changed', 'message.received')
    )),
    "whatsapp_consent" = (
      SELECT s."status" FROM "contact_consents" s
      WHERE s."business_id" = c."business_id" AND s."contact_id" = c."id" AND s."channel" = 'whatsapp'
      ORDER BY s."recorded_at" DESC, s."id" DESC LIMIT 1
    ),
    "email_consent" = (
      SELECT s."status" FROM "contact_consents" s
      WHERE s."business_id" = c."business_id" AND s."contact_id" = c."id" AND s."channel" = 'email'
      ORDER BY s."recorded_at" DESC, s."id" DESC LIMIT 1
    )
FROM (
  SELECT "business_id", "contact_id", array_agg("id" ORDER BY "occurred_at", "id") AS "ids"
  FROM "contact_touches" GROUP BY "business_id", "contact_id"
) t
WHERE t."business_id" = c."business_id" AND t."contact_id" = c."id";

-- ---- The ready segments: data, for every business; new ones copy them when they are created (packages/db identity.ts)

INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  (pg_temp.uuid_v7(), 'contacts.segment_presets', $json$[
    {
      "key": "new_leads_waiting",
      "name": "New leads not contacted in 48 hours",
      "rules": {"match": "all", "items": [
        {"field": "lead_status", "op": "is", "values": ["new"]},
        {"match": "any", "items": [
          {"field": "source", "op": "is_not", "values": ["import"]},
          {"field": "touch_source", "touch": "last", "op": "is_not", "values": ["import"]}
        ]},
        {"field": "touch_date", "touch": "last", "when": {"op": "not_within", "amount": 48, "unit": "hours"}}
      ]}
    },
    {
      "key": "recent_customers",
      "name": "Customers in the last 90 days",
      "rules": {"match": "all", "items": [
        {"field": "customer_since", "when": {"op": "within", "amount": 90, "unit": "days"}}
      ]}
    },
    {
      "key": "meta_leads_this_month",
      "name": "Leads from Meta ads this month",
      "rules": {"match": "any", "items": [
        {"match": "all", "items": [
          {"field": "touch_source", "touch": "first", "op": "is", "values": ["meta_lead_ad"]},
          {"field": "touch_date", "touch": "first", "when": {"op": "this_month"}}
        ]},
        {"match": "all", "items": [
          {"field": "touch_source", "touch": "last", "op": "is", "values": ["meta_lead_ad"]},
          {"field": "touch_date", "touch": "last", "when": {"op": "this_month"}}
        ]}
      ]}
    },
    {
      "key": "inactive_60_days",
      "name": "No activity in 60 days",
      "rules": {"match": "all", "items": [
        {"field": "last_activity", "when": {"op": "not_within", "amount": 60, "unit": "days"}}
      ]}
    }
  ]$json$)
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "contact_segments" ("id", "business_id", "name", "name_key", "rules", "preset_key", "created_by_type")
SELECT pg_temp.uuid_v7(), b."id", p."value" ->> 'name', lower(p."value" ->> 'name'), p."value" -> 'rules',
  p."value" ->> 'key', 'system'
FROM "businesses" b
CROSS JOIN "platform_settings" s
CROSS JOIN LATERAL jsonb_array_elements(s."value") p
WHERE s."key" = 'contacts.segment_presets';

-- ---- Indexes and keys ----------------------------------------------------------------------------------------

-- CreateIndex
CREATE INDEX "contact_segments_business_id_deleted_at_name_key_idx" ON "contact_segments"("business_id", "deleted_at", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "contact_segments_business_id_id_key" ON "contact_segments"("business_id", "id");

-- CreateIndex
CREATE INDEX "segment_snapshots_business_id_segment_id_id_idx" ON "segment_snapshots"("business_id", "segment_id", "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "segment_snapshots_business_id_id_key" ON "segment_snapshots"("business_id", "id");

-- CreateIndex
CREATE INDEX "segment_snapshot_recipients_business_id_contact_id_idx" ON "segment_snapshot_recipients"("business_id", "contact_id");

-- CreateIndex
CREATE UNIQUE INDEX "segment_snapshot_recipients_business_id_snapshot_id_contact_key" ON "segment_snapshot_recipients"("business_id", "snapshot_id", "contact_id");

-- CreateIndex
CREATE INDEX "contacts_business_id_last_activity_at_idx" ON "contacts"("business_id", "last_activity_at");

-- CreateIndex
CREATE INDEX "contacts_business_id_first_touch_id_idx" ON "contacts"("business_id", "first_touch_id");

-- CreateIndex
CREATE INDEX "contacts_business_id_last_touch_id_idx" ON "contacts"("business_id", "last_touch_id");

-- AddForeignKey
ALTER TABLE "contact_touches" ADD CONSTRAINT "contact_touches_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_touches" ADD CONSTRAINT "contact_touches_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_touches" ADD CONSTRAINT "contact_touches_business_id_campaign_id_fkey" FOREIGN KEY ("business_id", "campaign_id") REFERENCES "campaigns"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_touches" ADD CONSTRAINT "contact_touches_business_id_ad_id_fkey" FOREIGN KEY ("business_id", "ad_id") REFERENCES "ads"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_segments" ADD CONSTRAINT "contact_segments_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "segment_snapshots" ADD CONSTRAINT "segment_snapshots_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "segment_snapshots" ADD CONSTRAINT "segment_snapshots_business_id_segment_id_fkey" FOREIGN KEY ("business_id", "segment_id") REFERENCES "contact_segments"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "segment_snapshot_recipients" ADD CONSTRAINT "segment_snapshot_recipients_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "segment_snapshot_recipients" ADD CONSTRAINT "segment_snapshot_recipients_business_id_snapshot_id_fkey" FOREIGN KEY ("business_id", "snapshot_id") REFERENCES "segment_snapshots"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "segment_snapshot_recipients" ADD CONSTRAINT "segment_snapshot_recipients_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_business_id_first_touch_id_fkey" FOREIGN KEY ("business_id", "first_touch_id") REFERENCES "contact_touches"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_business_id_last_touch_id_fkey" FOREIGN KEY ("business_id", "last_touch_id") REFERENCES "contact_touches"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_business_id_customer_first_touch_id_fkey" FOREIGN KEY ("business_id", "customer_first_touch_id") REFERENCES "contact_touches"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_business_id_customer_last_touch_id_fkey" FOREIGN KEY ("business_id", "customer_last_touch_id") REFERENCES "contact_touches"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;

-- ---- Rules the database keeps ---------------------------------------------------------------------------------

ALTER TABLE "contacts" ADD CONSTRAINT "contacts_customer_touches_check"
  CHECK ("lead_status" = 'customer' OR ("customer_first_touch_id" IS NULL AND "customer_last_touch_id" IS NULL));

CREATE TRIGGER "contact_touches_no_update"
  BEFORE UPDATE ON "contact_touches"
  FOR EACH ROW EXECUTE FUNCTION "contact_history_no_update"();

-- The person's last activity: a touch (not an import), a note, a lead status change, a message from them.
CREATE FUNCTION "contact_touches_last_activity"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "contacts" c SET "last_activity_at" = n."at"
  FROM (
    SELECT "business_id", "contact_id", max("occurred_at") AS "at"
    FROM "new_rows" WHERE "source" <> 'import' GROUP BY "business_id", "contact_id"
  ) n
  WHERE c."business_id" = n."business_id" AND c."id" = n."contact_id" AND c."last_activity_at" < n."at";
  RETURN NULL;
END;
$$;
CREATE TRIGGER "contact_touches_last_activity"
  AFTER INSERT ON "contact_touches" REFERENCING NEW TABLE AS "new_rows"
  FOR EACH STATEMENT EXECUTE FUNCTION "contact_touches_last_activity"();

CREATE FUNCTION "contact_events_last_activity"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "contacts" c SET "last_activity_at" = n."at"
  FROM (
    SELECT "business_id", "contact_id", max("occurred_at") AS "at"
    FROM "new_rows" WHERE "type" IN ('note.added', 'lead_status.changed', 'message.received')
    GROUP BY "business_id", "contact_id"
  ) n
  WHERE c."business_id" = n."business_id" AND c."id" = n."contact_id" AND c."last_activity_at" < n."at";
  RETURN NULL;
END;
$$;
CREATE TRIGGER "contact_events_last_activity"
  AFTER INSERT ON "contact_events" REFERENCING NEW TABLE AS "new_rows"
  FOR EACH STATEMENT EXECUTE FUNCTION "contact_events_last_activity"();

-- The latest consent per channel, copied to the contact for segments. The contact is locked first: the second of two
-- records at the same moment then sees the first one.
CREATE FUNCTION "contact_consents_latest"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "contacts" c
  WHERE (c."business_id", c."id") IN (SELECT "business_id", "contact_id" FROM "new_rows")
  ORDER BY c."id" FOR NO KEY UPDATE;
  UPDATE "contacts" c
  SET "whatsapp_consent" = (
        SELECT s."status" FROM "contact_consents" s
        WHERE s."business_id" = c."business_id" AND s."contact_id" = c."id" AND s."channel" = 'whatsapp'
        ORDER BY s."recorded_at" DESC, s."id" DESC LIMIT 1
      ),
      "email_consent" = (
        SELECT s."status" FROM "contact_consents" s
        WHERE s."business_id" = c."business_id" AND s."contact_id" = c."id" AND s."channel" = 'email'
        ORDER BY s."recorded_at" DESC, s."id" DESC LIMIT 1
      )
  WHERE (c."business_id", c."id") IN (SELECT "business_id", "contact_id" FROM "new_rows");
  RETURN NULL;
END;
$$;
CREATE TRIGGER "contact_consents_latest"
  AFTER INSERT ON "contact_consents" REFERENCING NEW TABLE AS "new_rows"
  FOR EACH STATEMENT EXECUTE FUNCTION "contact_consents_latest"();

COMMIT;
