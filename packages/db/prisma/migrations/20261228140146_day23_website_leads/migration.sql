-- CreateEnum
CREATE TYPE "website_lead_outcome" AS ENUM ('created', 'matched');

-- AlterTable
ALTER TABLE "contact_consents" ADD COLUMN     "page_path" VARCHAR(2000),
ADD COLUMN     "user_agent" VARCHAR(500);

-- CreateTable
CREATE TABLE "website_leads" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "page_path" VARCHAR(2000) NOT NULL,
    "contact_id" UUID NOT NULL,
    "outcome" "website_lead_outcome" NOT NULL,
    "duplicate_flagged" BOOLEAN NOT NULL DEFAULT false,
    "previous_lead_status" "lead_status",
    "consent_whatsapp" BOOLEAN NOT NULL DEFAULT false,
    "consent_email" BOOLEAN NOT NULL DEFAULT false,
    "campaign_id" UUID,
    "ad_id" UUID,
    "utm" JSONB NOT NULL DEFAULT '{}',
    "submitted_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_leads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "website_leads_business_id_contact_id_idx" ON "website_leads"("business_id", "contact_id");

-- CreateIndex
CREATE INDEX "website_leads_business_id_form_id_id_idx" ON "website_leads"("business_id", "form_id", "id" DESC);

-- CreateIndex
CREATE INDEX "website_leads_business_id_campaign_id_idx" ON "website_leads"("business_id", "campaign_id");

-- CreateIndex
CREATE INDEX "website_leads_business_id_ad_id_idx" ON "website_leads"("business_id", "ad_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_leads_business_id_submission_id_key" ON "website_leads"("business_id", "submission_id");

-- CreateIndex
CREATE UNIQUE INDEX "website_leads_business_id_id_key" ON "website_leads"("business_id", "id");

-- AddForeignKey
ALTER TABLE "website_leads" ADD CONSTRAINT "website_leads_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_leads" ADD CONSTRAINT "website_leads_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_leads" ADD CONSTRAINT "website_leads_business_id_campaign_id_fkey" FOREIGN KEY ("business_id", "campaign_id") REFERENCES "campaigns"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "website_leads" ADD CONSTRAINT "website_leads_business_id_ad_id_fkey" FOREIGN KEY ("business_id", "ad_id") REFERENCES "ads"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Hand-written (D33): an ad without its campaign means nothing.
ALTER TABLE "website_leads" ADD CONSTRAINT "website_leads_ad_check"
  CHECK ("ad_id" IS NULL OR "campaign_id" IS NOT NULL);
