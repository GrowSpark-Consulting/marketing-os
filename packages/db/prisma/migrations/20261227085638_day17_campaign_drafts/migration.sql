-- CreateEnum
CREATE TYPE "campaign_draft_status" AS ENUM ('draft', 'submitted');

-- CreateTable
CREATE TABLE "campaign_drafts" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "status" "campaign_draft_status" NOT NULL DEFAULT 'draft',
    "ad_account_external_id" VARCHAR(32) NOT NULL,
    "ad_account_name" VARCHAR(255) NOT NULL,
    "ad_account_currency" CHAR(3) NOT NULL,
    "ad_account_timezone" VARCHAR(64) NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "steps" JSONB NOT NULL DEFAULT '{}',
    "validation" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_type" "actor_type" NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "campaign_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaign_drafts_business_id_id_idx" ON "campaign_drafts"("business_id", "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "campaign_drafts_business_id_id_key" ON "campaign_drafts"("business_id", "id");

-- AddForeignKey
ALTER TABLE "campaign_drafts" ADD CONSTRAINT "campaign_drafts_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
