-- CreateEnum
CREATE TYPE "scheduled_task_status" AS ENUM ('scheduled', 'running', 'done', 'failed', 'paused', 'cancelled');

-- CreateEnum
CREATE TYPE "scheduled_task_result" AS ENUM ('succeeded', 'failed');

-- CreateTable
CREATE TABLE "scheduled_tasks" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "module" VARCHAR(32) NOT NULL,
    "kind" VARCHAR(100) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "status" "scheduled_task_status" NOT NULL DEFAULT 'scheduled',
    "payload" JSONB NOT NULL,
    "run_at" TIMESTAMPTZ(3) NOT NULL,
    "repeat_pattern" VARCHAR(100),
    "timezone" VARCHAR(64) NOT NULL,
    "next_run_at" TIMESTAMPTZ(3),
    "last_run_at" TIMESTAMPTZ(3),
    "last_result" "scheduled_task_result",
    "failure_reason" VARCHAR(200),
    "created_by_type" "actor_type" NOT NULL,
    "created_by_user_id" UUID,
    "approval_id" UUID,
    "queue_job_id" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scheduled_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "scheduled_tasks_business_id_status_next_run_at_idx" ON "scheduled_tasks"("business_id", "status", "next_run_at");

-- CreateIndex
CREATE INDEX "scheduled_tasks_business_id_module_created_at_idx" ON "scheduled_tasks"("business_id", "module", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "scheduled_tasks_business_id_id_key" ON "scheduled_tasks"("business_id", "id");

-- AddForeignKey
ALTER TABLE "scheduled_tasks" ADD CONSTRAINT "scheduled_tasks_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "scheduled_tasks" ADD CONSTRAINT "scheduled_tasks_business_id_approval_id_fkey" FOREIGN KEY ("business_id", "approval_id") REFERENCES "approvals"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
