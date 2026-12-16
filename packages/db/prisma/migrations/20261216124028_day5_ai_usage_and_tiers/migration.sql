-- CreateEnum
CREATE TYPE "ai_tier" AS ENUM ('light', 'medium', 'heavy');

-- CreateEnum
CREATE TYPE "ai_capability" AS ENUM ('text', 'image', 'embedding', 'transcription');

-- CreateTable
CREATE TABLE "ai_model_defaults" (
    "id" UUID NOT NULL,
    "task" VARCHAR(64) NOT NULL,
    "capability" "ai_capability" NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_model_defaults_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_feature_tiers" (
    "id" UUID NOT NULL,
    "task" VARCHAR(64) NOT NULL,
    "label" VARCHAR(100) NOT NULL,
    "tier" "ai_tier" NOT NULL,
    "credits_per_unit" INTEGER NOT NULL,
    "unit" VARCHAR(32) NOT NULL,
    "max_units" INTEGER NOT NULL DEFAULT 1,
    "shows_heavy_notice" BOOLEAN NOT NULL DEFAULT false,
    "revenue_critical" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_feature_tiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "user_id" UUID,
    "task" VARCHAR(64) NOT NULL,
    "tier" "ai_tier" NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "cached_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "images" INTEGER NOT NULL DEFAULT 0,
    "audio_seconds" INTEGER NOT NULL DEFAULT 0,
    "units" INTEGER NOT NULL DEFAULT 1,
    "estimated_cost_micros" INTEGER NOT NULL,
    "cost_currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "credits" INTEGER NOT NULL,
    "job_id" VARCHAR(200),
    "correlation_id" VARCHAR(128) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_notice_preferences" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "task" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_notice_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_model_defaults_task_key" ON "ai_model_defaults"("task");

-- CreateIndex
CREATE UNIQUE INDEX "ai_feature_tiers_task_key" ON "ai_feature_tiers"("task");

-- CreateIndex
CREATE INDEX "ai_usage_business_id_created_at_idx" ON "ai_usage"("business_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ai_notice_preferences_business_id_membership_id_task_key" ON "ai_notice_preferences"("business_id", "membership_id", "task");

-- AddForeignKey
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_notice_preferences" ADD CONSTRAINT "ai_notice_preferences_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_notice_preferences" ADD CONSTRAINT "ai_notice_preferences_business_id_membership_id_fkey" FOREIGN KEY ("business_id", "membership_id") REFERENCES "memberships"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
