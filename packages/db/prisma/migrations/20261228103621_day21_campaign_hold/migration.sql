-- CreateEnum
CREATE TYPE "campaign_hold_kind" AS ENUM ('pause_all', 'monthly_limit');

-- AlterTable
ALTER TABLE "approvals" ADD COLUMN     "stale" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "campaign_drafts" ADD COLUMN     "content_version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "held_at" TIMESTAMPTZ(3),
ADD COLUMN     "held_by_type" "actor_type",
ADD COLUMN     "held_by_user_id" UUID,
ADD COLUMN     "hold_kind" "campaign_hold_kind",
ADD COLUMN     "hold_reason" VARCHAR(1000);

-- Hand-written (D31): what Prisma cannot express, and the rows that exist already.
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_hold_check"
  CHECK (("hold_kind" IS NULL) = ("held_at" IS NULL) AND ("hold_kind" IS NULL) = ("held_by_type" IS NULL)
    AND ("hold_kind" IS NOT NULL OR ("held_by_user_id" IS NULL AND "hold_reason" IS NULL)));
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_stale_check"
  CHECK (NOT "stale" OR "status" = 'cancelled');

-- Approvals that wait name the draft's version of before this migration: both start from the same number.
UPDATE "campaign_drafts" SET "content_version" = "version";

-- What the monthly limit or "Pause all" stopped before today is on hold too. Who pressed "Pause all" is in
-- the activity log only.
UPDATE "campaigns"
  SET "hold_kind" = 'monthly_limit', "held_at" = COALESCE("paused_at", "updated_at"), "held_by_type" = 'system'
  WHERE "status" = 'paused' AND "paused_reason" = 'monthly_limit';
UPDATE "campaigns"
  SET "hold_kind" = 'pause_all', "held_at" = "updated_at", "held_by_type" = 'user'
  WHERE "status" = 'blocked' AND "problem_code" = 'stopped_by_pause';
