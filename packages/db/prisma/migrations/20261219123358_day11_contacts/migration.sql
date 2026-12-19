-- Day 11 (generated, then edited by hand): contacts, tags, custom fields, consent, timeline and
-- duplicate flags (Week 2 plan day 11; D19). Delete rules approved 19 Dec 2026 (a-contacts.prisma).

-- Contact search (name, phone, email; ILIKE '%q%') uses trigram GIN indexes that start with
-- business_id (rule 2). pg_trgm gives the trigram operator class, btree_gin the uuid one. Both are
-- PostgreSQL contrib modules marked "trusted" (PostgreSQL 17 docs): a non-superuser with CREATE on
-- the database installs them, as our migration role does on Supabase. Like pgvector (day 8) they
-- live in the "extensions" schema and our SQL names it (extensions.gin_trgm_ops), so nothing depends
-- on search_path. D19 records the Supabase check.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS btree_gin WITH SCHEMA extensions;

-- CreateEnum
CREATE TYPE "contact_source" AS ENUM ('manual', 'import', 'form', 'ad_lead', 'whatsapp', 'email');

-- CreateEnum
CREATE TYPE "lead_status" AS ENUM ('new', 'contacted', 'customer', 'lost');

-- CreateEnum
CREATE TYPE "consent_channel" AS ENUM ('whatsapp', 'email', 'sms');

-- CreateEnum
CREATE TYPE "consent_status" AS ENUM ('granted', 'withdrawn');

-- CreateEnum
CREATE TYPE "consent_source" AS ENUM ('form', 'import', 'manual', 'ad_lead');

-- CreateEnum
CREATE TYPE "custom_field_type" AS ENUM ('text', 'number', 'date', 'single_choice');

-- CreateEnum
CREATE TYPE "contact_duplicate_status" AS ENUM ('open', 'dismissed');

-- CreateTable
CREATE TABLE "contacts" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "name" VARCHAR(200),
    "phone" VARCHAR(16),
    "email" VARCHAR(254),
    "city" VARCHAR(100),
    "source" "contact_source" NOT NULL,
    "lead_status" "lead_status" NOT NULL DEFAULT 'new',
    "customer_value_minor" BIGINT,
    "customer_value_currency" CHAR(3),
    "customer_since" TIMESTAMPTZ(3),
    "custom_fields" JSONB NOT NULL DEFAULT '{}',
    "created_by_type" "actor_type" NOT NULL,
    "created_by_user_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "erase_requested_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_tags" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "name_key" VARCHAR(50) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_tag_links" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_tag_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_custom_fields" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "label" VARCHAR(50) NOT NULL,
    "label_key" VARCHAR(50) NOT NULL,
    "type" "custom_field_type" NOT NULL,
    "choices" JSONB NOT NULL DEFAULT '[]',
    "position" INTEGER NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "created_by_type" "actor_type" NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_custom_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_consents" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "channel" "consent_channel" NOT NULL,
    "status" "consent_status" NOT NULL,
    "source" "consent_source" NOT NULL,
    "wording" VARCHAR(1000),
    "ip_address" VARCHAR(45),
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by_type" "actor_type" NOT NULL,
    "recorded_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_events" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "type" VARCHAR(100) NOT NULL,
    "actor_type" "actor_type" NOT NULL,
    "actor_user_id" UUID,
    "reason" VARCHAR(1000),
    "data" JSONB NOT NULL DEFAULT '{}',
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_duplicates" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "contact_a_id" UUID NOT NULL,
    "contact_b_id" UUID NOT NULL,
    "matched_phone" VARCHAR(16),
    "matched_email" VARCHAR(254),
    "status" "contact_duplicate_status" NOT NULL DEFAULT 'open',
    "dismissed_at" TIMESTAMPTZ(3),
    "dismissed_by_type" "actor_type",
    "dismissed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_duplicates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contacts_business_id_deleted_at_id_idx" ON "contacts"("business_id", "deleted_at", "id" DESC);

-- CreateIndex
CREATE INDEX "contacts_business_id_phone_idx" ON "contacts"("business_id", "phone");

-- CreateIndex
CREATE INDEX "contacts_business_id_email_idx" ON "contacts"("business_id", "email");

-- CreateIndex
CREATE INDEX "contacts_business_id_lead_status_idx" ON "contacts"("business_id", "lead_status");

-- CreateIndex
CREATE INDEX "contacts_business_id_customer_since_idx" ON "contacts"("business_id", "customer_since");

-- CreateIndex
CREATE INDEX "contacts_business_id_name_trgm_idx" ON "contacts" USING GIN ("business_id" extensions.uuid_ops, "name" extensions.gin_trgm_ops);

-- CreateIndex
CREATE INDEX "contacts_business_id_phone_trgm_idx" ON "contacts" USING GIN ("business_id" extensions.uuid_ops, "phone" extensions.gin_trgm_ops);

-- CreateIndex
CREATE INDEX "contacts_business_id_email_trgm_idx" ON "contacts" USING GIN ("business_id" extensions.uuid_ops, "email" extensions.gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "contacts_business_id_id_key" ON "contacts"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "contact_tags_business_id_id_key" ON "contact_tags"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "contact_tags_business_id_name_key_key" ON "contact_tags"("business_id", "name_key");

-- CreateIndex
CREATE INDEX "contact_tag_links_business_id_tag_id_idx" ON "contact_tag_links"("business_id", "tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "contact_tag_links_business_id_contact_id_tag_id_key" ON "contact_tag_links"("business_id", "contact_id", "tag_id");

-- CreateIndex
CREATE INDEX "contact_custom_fields_business_id_archived_at_position_idx" ON "contact_custom_fields"("business_id", "archived_at", "position");

-- CreateIndex
CREATE UNIQUE INDEX "contact_custom_fields_business_id_id_key" ON "contact_custom_fields"("business_id", "id");

-- CreateIndex
CREATE INDEX "contact_consents_business_id_contact_id_channel_id_idx" ON "contact_consents"("business_id", "contact_id", "channel", "id" DESC);

-- CreateIndex
CREATE INDEX "contact_events_business_id_contact_id_id_idx" ON "contact_events"("business_id", "contact_id", "id" DESC);

-- CreateIndex
CREATE INDEX "contact_duplicates_business_id_status_id_idx" ON "contact_duplicates"("business_id", "status", "id" DESC);

-- CreateIndex
CREATE INDEX "contact_duplicates_business_id_contact_a_id_idx" ON "contact_duplicates"("business_id", "contact_a_id");

-- CreateIndex
CREATE INDEX "contact_duplicates_business_id_contact_b_id_idx" ON "contact_duplicates"("business_id", "contact_b_id");

-- CreateIndex
CREATE UNIQUE INDEX "contact_duplicates_business_id_id_key" ON "contact_duplicates"("business_id", "id");

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_tags" ADD CONSTRAINT "contact_tags_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_tag_links" ADD CONSTRAINT "contact_tag_links_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_tag_links" ADD CONSTRAINT "contact_tag_links_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_tag_links" ADD CONSTRAINT "contact_tag_links_business_id_tag_id_fkey" FOREIGN KEY ("business_id", "tag_id") REFERENCES "contact_tags"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_custom_fields" ADD CONSTRAINT "contact_custom_fields_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_consents" ADD CONSTRAINT "contact_consents_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_consents" ADD CONSTRAINT "contact_consents_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_events" ADD CONSTRAINT "contact_events_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_events" ADD CONSTRAINT "contact_events_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_duplicates" ADD CONSTRAINT "contact_duplicates_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_duplicates" ADD CONSTRAINT "contact_duplicates_business_id_contact_a_id_fkey" FOREIGN KEY ("business_id", "contact_a_id") REFERENCES "contacts"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_duplicates" ADD CONSTRAINT "contact_duplicates_business_id_contact_b_id_fkey" FOREIGN KEY ("business_id", "contact_b_id") REFERENCES "contacts"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- A contact needs a phone or an email (D19).
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_phone_or_email_check"
  CHECK ("phone" IS NOT NULL OR "email" IS NOT NULL);
-- The customer value exists only while the status is customer, with its currency, never negative.
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_customer_value_check"
  CHECK (("customer_value_minor" IS NULL) = ("customer_value_currency" IS NULL)
     AND ("customer_value_minor" IS NULL OR "customer_value_minor" >= 0)
     AND ("lead_status" = 'customer' OR "customer_value_minor" IS NULL));
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_custom_fields_check"
  CHECK (jsonb_typeof("custom_fields") = 'object');
ALTER TABLE "contact_custom_fields" ADD CONSTRAINT "contact_custom_fields_choices_check"
  CHECK (jsonb_typeof("choices") = 'array');
ALTER TABLE "contact_events" ADD CONSTRAINT "contact_events_data_check"
  CHECK (jsonb_typeof("data") = 'object');
-- One row per pair, smaller ID first; it matched on at least one value.
ALTER TABLE "contact_duplicates" ADD CONSTRAINT "contact_duplicates_pair_check"
  CHECK ("contact_a_id" < "contact_b_id"
     AND ("matched_phone" IS NOT NULL OR "matched_email" IS NOT NULL));

-- Consent proof and the timeline are never rewritten: UPDATE is refused whoever runs it. DELETE stays
-- possible for the erase and hard-delete jobs (the tenant client refuses it everywhere else).
CREATE FUNCTION "contact_history_no_update"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: UPDATE is not allowed', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "contact_consents_no_update"
  BEFORE UPDATE ON "contact_consents"
  FOR EACH ROW EXECUTE FUNCTION "contact_history_no_update"();

CREATE TRIGGER "contact_events_no_update"
  BEFORE UPDATE ON "contact_events"
  FOR EACH ROW EXECUTE FUNCTION "contact_history_no_update"();
