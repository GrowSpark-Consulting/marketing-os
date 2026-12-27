-- CreateEnum
CREATE TYPE "lead_webhook_status" AS ENUM ('not_subscribed', 'subscribed', 'failed');

-- CreateEnum
CREATE TYPE "lead_form_origin" AS ENUM ('marketing_os', 'meta');

-- CreateEnum
CREATE TYPE "meta_lead_via" AS ENUM ('webhook', 'safety_net');

-- CreateEnum
CREATE TYPE "meta_lead_contact_outcome" AS ENUM ('created', 'matched', 'no_contact');

-- CreateEnum
CREATE TYPE "webhook_event_status" AS ENUM ('received', 'processed', 'ignored', 'failed');

-- AlterTable
ALTER TABLE "connected_assets" ADD COLUMN     "lead_webhook_changed_at" TIMESTAMPTZ(3),
ADD COLUMN     "lead_webhook_failure" VARCHAR(32),
ADD COLUMN     "lead_webhook_status" "lead_webhook_status" NOT NULL DEFAULT 'not_subscribed';

-- CreateTable
CREATE TABLE "lead_forms" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "meta_form_id" VARCHAR(32) NOT NULL,
    "page_external_id" VARCHAR(32) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "origin" "lead_form_origin" NOT NULL,
    "locale" VARCHAR(8),
    "questions" JSONB NOT NULL DEFAULT '[]',
    "consent" JSONB,
    "privacy_policy" JSONB,
    "thank_you" JSONB,
    "leads_count" INTEGER NOT NULL DEFAULT 0,
    "last_lead_at" TIMESTAMPTZ(3),
    "leads_checked_at" TIMESTAMPTZ(3),
    "created_by_type" "actor_type" NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meta_leads" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "meta_lead_id" VARCHAR(32) NOT NULL,
    "meta_form_id" VARCHAR(32) NOT NULL,
    "meta_page_id" VARCHAR(32) NOT NULL,
    "meta_ad_id" VARCHAR(32),
    "meta_adset_id" VARCHAR(32),
    "meta_campaign_id" VARCHAR(32),
    "is_organic" BOOLEAN NOT NULL DEFAULT false,
    "lead_form_id" UUID,
    "contact_id" UUID,
    "contact_outcome" "meta_lead_contact_outcome" NOT NULL,
    "consent_whatsapp" BOOLEAN NOT NULL DEFAULT false,
    "consent_email" BOOLEAN NOT NULL DEFAULT false,
    "via" "meta_lead_via" NOT NULL,
    "submitted_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meta_leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meta_lead_payloads" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meta_lead_payloads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "platform" VARCHAR(32) NOT NULL,
    "event_key" VARCHAR(200) NOT NULL,
    "topic" VARCHAR(64) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" "webhook_event_status" NOT NULL DEFAULT 'received',
    "error" VARCHAR(200),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lead_forms_business_id_id_idx" ON "lead_forms"("business_id", "id" DESC);

-- CreateIndex
CREATE INDEX "lead_forms_business_id_page_external_id_idx" ON "lead_forms"("business_id", "page_external_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_forms_business_id_meta_form_id_key" ON "lead_forms"("business_id", "meta_form_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_forms_business_id_id_key" ON "lead_forms"("business_id", "id");

-- CreateIndex
CREATE INDEX "meta_leads_business_id_id_idx" ON "meta_leads"("business_id", "id" DESC);

-- CreateIndex
CREATE INDEX "meta_leads_business_id_lead_form_id_id_idx" ON "meta_leads"("business_id", "lead_form_id", "id" DESC);

-- CreateIndex
CREATE INDEX "meta_leads_business_id_contact_id_idx" ON "meta_leads"("business_id", "contact_id");

-- CreateIndex
CREATE INDEX "meta_leads_business_id_meta_campaign_id_idx" ON "meta_leads"("business_id", "meta_campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "meta_leads_business_id_meta_lead_id_key" ON "meta_leads"("business_id", "meta_lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "meta_leads_business_id_id_key" ON "meta_leads"("business_id", "id");

-- CreateIndex
CREATE INDEX "meta_lead_payloads_business_id_expires_at_idx" ON "meta_lead_payloads"("business_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "meta_lead_payloads_business_id_lead_id_key" ON "meta_lead_payloads"("business_id", "lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "meta_lead_payloads_business_id_id_key" ON "meta_lead_payloads"("business_id", "id");

-- CreateIndex
CREATE INDEX "webhook_events_business_id_received_at_idx" ON "webhook_events"("business_id", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_business_id_platform_event_key_key" ON "webhook_events"("business_id", "platform", "event_key");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_business_id_id_key" ON "webhook_events"("business_id", "id");

-- AddForeignKey
ALTER TABLE "lead_forms" ADD CONSTRAINT "lead_forms_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meta_leads" ADD CONSTRAINT "meta_leads_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meta_leads" ADD CONSTRAINT "meta_leads_business_id_lead_form_id_fkey" FOREIGN KEY ("business_id", "lead_form_id") REFERENCES "lead_forms"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meta_leads" ADD CONSTRAINT "meta_leads_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meta_lead_payloads" ADD CONSTRAINT "meta_lead_payloads_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meta_lead_payloads" ADD CONSTRAINT "meta_lead_payloads_business_id_lead_id_fkey" FOREIGN KEY ("business_id", "lead_id") REFERENCES "meta_leads"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
