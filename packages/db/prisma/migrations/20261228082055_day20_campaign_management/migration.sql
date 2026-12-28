-- CreateEnum
CREATE TYPE "campaign_pause_reason" AS ENUM ('person', 'ai', 'monthly_limit', 'outside');

-- CreateEnum
CREATE TYPE "campaign_change_kind" AS ENUM ('pause', 'resume', 'budget');

-- CreateEnum
CREATE TYPE "campaign_change_status" AS ENUM ('in_progress', 'failed');

-- CreateEnum
CREATE TYPE "ad_metrics_level" AS ENUM ('account', 'campaign', 'ad_set', 'ad');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "campaign_status" ADD VALUE 'paused';
ALTER TYPE "campaign_status" ADD VALUE 'ended';

-- AlterTable
ALTER TABLE "ad_sets" ADD COLUMN     "delivery_status" VARCHAR(40);

-- AlterTable
ALTER TABLE "ads" ADD COLUMN     "delivery_status" VARCHAR(40);

-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "budget_day" DATE,
ADD COLUMN     "budget_day_start_minor" BIGINT,
ADD COLUMN     "change_budget_minor" BIGINT,
ADD COLUMN     "change_kind" "campaign_change_kind",
ADD COLUMN     "change_message" VARCHAR(1000),
ADD COLUMN     "change_next_step" VARCHAR(500),
ADD COLUMN     "change_pause_reason" "campaign_pause_reason",
ADD COLUMN     "change_requested_at" TIMESTAMPTZ(3),
ADD COLUMN     "change_requested_by_type" "actor_type",
ADD COLUMN     "change_requested_by_user_id" UUID,
ADD COLUMN     "change_status" "campaign_change_status",
ADD COLUMN     "changed_outside_at" TIMESTAMPTZ(3),
ADD COLUMN     "changed_outside_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "ended_at" TIMESTAMPTZ(3),
ADD COLUMN     "paused_at" TIMESTAMPTZ(3),
ADD COLUMN     "paused_reason" "campaign_pause_reason",
ADD COLUMN     "pending_approval_id" UUID;

-- CreateTable
CREATE TABLE "ad_metrics_daily" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "ad_account_external_id" VARCHAR(32) NOT NULL,
    "level" "ad_metrics_level" NOT NULL,
    "meta_object_id" VARCHAR(32) NOT NULL,
    "campaign_id" UUID,
    "date" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "spend_minor" BIGINT NOT NULL,
    "impressions" BIGINT NOT NULL,
    "reach" BIGINT NOT NULL,
    "clicks" BIGINT NOT NULL,
    "leads" INTEGER NOT NULL,
    "ctr" DECIMAL(9,4) NOT NULL,
    "cpm_minor" BIGINT NOT NULL,
    "frequency" DECIMAL(9,4) NOT NULL,
    "synced_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_metrics_daily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ad_metrics_daily_business_id_ad_account_external_id_level_d_idx" ON "ad_metrics_daily"("business_id", "ad_account_external_id", "level", "date");

-- CreateIndex
CREATE INDEX "ad_metrics_daily_business_id_campaign_id_level_date_idx" ON "ad_metrics_daily"("business_id", "campaign_id", "level", "date");

-- CreateIndex
CREATE UNIQUE INDEX "ad_metrics_daily_business_id_level_meta_object_id_date_key" ON "ad_metrics_daily"("business_id", "level", "meta_object_id", "date");

-- CreateIndex
CREATE INDEX "campaigns_business_id_pending_approval_id_idx" ON "campaigns"("business_id", "pending_approval_id");

-- CreateIndex
CREATE INDEX "campaigns_business_id_ad_account_external_id_status_idx" ON "campaigns"("business_id", "ad_account_external_id", "status");

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_business_id_pending_approval_id_fkey" FOREIGN KEY ("business_id", "pending_approval_id") REFERENCES "approvals"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ad_metrics_daily" ADD CONSTRAINT "ad_metrics_daily_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ad_metrics_daily" ADD CONSTRAINT "ad_metrics_daily_business_id_campaign_id_fkey" FOREIGN KEY ("business_id", "campaign_id") REFERENCES "campaigns"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Hand-written (D30): what Prisma cannot express, and the monthly limit's alert levels as data
-- (CLAUDE.md rule 7; Raja to confirm the numbers).
ALTER TABLE "ad_metrics_daily" ADD CONSTRAINT "ad_metrics_daily_campaign_check"
  CHECK (("level" = 'account') = ("campaign_id" IS NULL));
ALTER TABLE "ad_metrics_daily" ADD CONSTRAINT "ad_metrics_daily_numbers_check"
  CHECK ("spend_minor" >= 0 AND "impressions" >= 0 AND "reach" >= 0 AND "clicks" >= 0 AND "leads" >= 0
    AND "cpm_minor" >= 0);

INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  ('01a2bc10-5a40-7c31-9d52-6f0e4b7a1c20', 'business.default_settings',
   '{"ads.monthly_limit_alerts": {"notifyPercents": [80, 90], "pausePercent": 100}}')
ON CONFLICT ("key") DO UPDATE
  SET "value" = EXCLUDED."value" || "platform_settings"."value", "updated_at" = CURRENT_TIMESTAMP
  WHERE jsonb_typeof("platform_settings"."value") = 'object';

-- The same row for the businesses that exist already (UUID v7 as in day 17's migration).
INSERT INTO "business_settings" ("id", "business_id", "key", "value")
SELECT
  encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
        PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
        FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid,
  b."id", 'ads.monthly_limit_alerts', '{"notifyPercents": [80, 90], "pausePercent": 100}'::jsonb
FROM "businesses" b
ON CONFLICT ("business_id", "key") DO NOTHING;
