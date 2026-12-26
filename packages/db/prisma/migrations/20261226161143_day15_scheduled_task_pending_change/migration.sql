-- AlterTable
ALTER TABLE "scheduled_tasks" ADD COLUMN     "pending_approval_id" UUID;

-- AddForeignKey
ALTER TABLE "scheduled_tasks" ADD CONSTRAINT "scheduled_tasks_business_id_pending_approval_id_fkey" FOREIGN KEY ("business_id", "pending_approval_id") REFERENCES "approvals"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
