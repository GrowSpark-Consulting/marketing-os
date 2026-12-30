-- AlterTable
ALTER TABLE "approved_plan_items" ADD COLUMN     "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
