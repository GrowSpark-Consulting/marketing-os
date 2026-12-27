-- AlterTable
ALTER TABLE "lead_forms" ADD COLUMN     "last_checked_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "lead_forms_business_id_last_checked_at_idx" ON "lead_forms"("business_id", "last_checked_at");
