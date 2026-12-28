-- CreateEnum
CREATE TYPE "campaign_status" AS ENUM ('waiting_for_approval', 'publishing', 'waiting_for_images', 'publishing_off', 'failed', 'needs_payment_method', 'blocked', 'scheduled', 'active', 'deleting', 'deleted', 'not_approved');

-- CreateEnum
CREATE TYPE "campaign_publish_step" AS ENUM ('images', 'campaign', 'ad_set', 'creative', 'ad', 'activate');

-- CreateEnum
CREATE TYPE "campaign_budget_type" AS ENUM ('daily', 'lifetime');

-- CreateEnum
CREATE TYPE "campaign_budget_level" AS ENUM ('campaign', 'ad_set');

-- CreateEnum
CREATE TYPE "meta_object_state" AS ENUM ('not_created', 'paused', 'active', 'deleted');

-- CreateTable
CREATE TABLE "campaigns" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "status" "campaign_status" NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "goal" VARCHAR(32) NOT NULL,
    "lead_method" VARCHAR(32) NOT NULL,
    "ad_account_external_id" VARCHAR(32) NOT NULL,
    "ad_account_name" VARCHAR(255) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "timezone" VARCHAR(64) NOT NULL,
    "budget_minor" BIGINT NOT NULL,
    "budget_type" "campaign_budget_type" NOT NULL,
    "budget_level" "campaign_budget_level" NOT NULL,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "meta_campaign_id" VARCHAR(32),
    "meta_state" "meta_object_state" NOT NULL DEFAULT 'not_created',
    "create_started_at" TIMESTAMPTZ(3),
    "delivery_status" VARCHAR(40),
    "delivery_checked_at" TIMESTAMPTZ(3),
    "publish_step" "campaign_publish_step",
    "failed_step" "campaign_publish_step",
    "problem_code" VARCHAR(40),
    "problem_message" VARCHAR(1000),
    "problem_next_step" VARCHAR(500),
    "requested_by_type" "actor_type" NOT NULL,
    "requested_by_user_id" UUID,
    "reason" VARCHAR(1000),
    "approval_id" UUID,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "self_approved" BOOLEAN NOT NULL DEFAULT false,
    "job_id" VARCHAR(200),
    "lease_token" UUID,
    "lease_until" TIMESTAMPTZ(3),
    "scheduled_task_id" UUID,
    "activated_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_sets" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "meta_ad_set_id" VARCHAR(32),
    "meta_state" "meta_object_state" NOT NULL DEFAULT 'not_created',
    "create_started_at" TIMESTAMPTZ(3),
    "meta_starts_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_sets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_creatives" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "meta_creative_id" VARCHAR(32),
    "meta_state" "meta_object_state" NOT NULL DEFAULT 'not_created',
    "create_started_at" TIMESTAMPTZ(3),
    "destination_url" VARCHAR(4096),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_creatives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ads" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "ad_set_id" UUID NOT NULL,
    "creative_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "meta_ad_id" VARCHAR(32),
    "meta_state" "meta_object_state" NOT NULL DEFAULT 'not_created',
    "create_started_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaigns_business_id_id_idx" ON "campaigns"("business_id", "id" DESC);

-- CreateIndex
CREATE INDEX "campaigns_business_id_draft_id_idx" ON "campaigns"("business_id", "draft_id");

-- CreateIndex
CREATE INDEX "campaigns_business_id_scheduled_task_id_idx" ON "campaigns"("business_id", "scheduled_task_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_business_id_id_key" ON "campaigns"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_business_id_meta_campaign_id_key" ON "campaigns"("business_id", "meta_campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_business_id_approval_id_key" ON "campaigns"("business_id", "approval_id");

-- CreateIndex
CREATE INDEX "ad_sets_business_id_campaign_id_idx" ON "ad_sets"("business_id", "campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "ad_sets_business_id_id_key" ON "ad_sets"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ad_sets_business_id_meta_ad_set_id_key" ON "ad_sets"("business_id", "meta_ad_set_id");

-- CreateIndex
CREATE INDEX "ad_creatives_business_id_campaign_id_idx" ON "ad_creatives"("business_id", "campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "ad_creatives_business_id_id_key" ON "ad_creatives"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ad_creatives_business_id_meta_creative_id_key" ON "ad_creatives"("business_id", "meta_creative_id");

-- CreateIndex
CREATE INDEX "ads_business_id_ad_set_id_idx" ON "ads"("business_id", "ad_set_id");

-- CreateIndex
CREATE INDEX "ads_business_id_creative_id_idx" ON "ads"("business_id", "creative_id");

-- CreateIndex
CREATE UNIQUE INDEX "ads_business_id_id_key" ON "ads"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ads_business_id_meta_ad_id_key" ON "ads"("business_id", "meta_ad_id");

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_business_id_draft_id_fkey" FOREIGN KEY ("business_id", "draft_id") REFERENCES "campaign_drafts"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_business_id_approval_id_fkey" FOREIGN KEY ("business_id", "approval_id") REFERENCES "approvals"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_business_id_scheduled_task_id_fkey" FOREIGN KEY ("business_id", "scheduled_task_id") REFERENCES "scheduled_tasks"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ad_sets" ADD CONSTRAINT "ad_sets_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ad_sets" ADD CONSTRAINT "ad_sets_business_id_campaign_id_fkey" FOREIGN KEY ("business_id", "campaign_id") REFERENCES "campaigns"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_business_id_campaign_id_fkey" FOREIGN KEY ("business_id", "campaign_id") REFERENCES "campaigns"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ads" ADD CONSTRAINT "ads_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ads" ADD CONSTRAINT "ads_business_id_ad_set_id_fkey" FOREIGN KEY ("business_id", "ad_set_id") REFERENCES "ad_sets"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ads" ADD CONSTRAINT "ads_business_id_creative_id_fkey" FOREIGN KEY ("business_id", "creative_id") REFERENCES "ad_creatives"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
