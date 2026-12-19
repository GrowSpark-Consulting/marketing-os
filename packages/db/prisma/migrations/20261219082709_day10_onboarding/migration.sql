-- CreateEnum
CREATE TYPE "onboarding_status" AS ENUM ('in_progress', 'finished');

-- CreateTable
CREATE TABLE "business_onboarding" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "status" "onboarding_status" NOT NULL DEFAULT 'in_progress',
    "current_question_id" VARCHAR(40),
    "answers" JSONB NOT NULL DEFAULT '{}',
    "skipped_question_ids" VARCHAR(40)[] DEFAULT ARRAY[]::VARCHAR(40)[],
    "follow_up" JSONB,
    "followed_up_question_ids" VARCHAR(40)[] DEFAULT ARRAY[]::VARCHAR(40)[],
    "scan_count" INTEGER NOT NULL DEFAULT 0,
    "finished_at" TIMESTAMPTZ(3),
    "finished_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_onboarding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "business_onboarding_business_id_key" ON "business_onboarding"("business_id");

-- AddForeignKey
ALTER TABLE "business_onboarding" ADD CONSTRAINT "business_onboarding_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AI tasks of day 10 (data, CLAUDE.md rule 7; D18): onboarding suggestions and the one follow-up
-- per describing question. Both light, never a cost notice; when they cannot run, the chat uses
-- the industry starter pack and the question's own follow-up wording.
INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a28d69-9cfd-748f-8508-d9230bc37011', 'onboarding.suggest', 'Onboarding suggestions', 'light', 1, 'request', 1, false, false),
  ('01a28d69-9cff-7662-aac7-24ab8e9534db', 'onboarding.follow_up', 'Onboarding follow-up question', 'light', 1, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;

INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a28d69-9cff-7d21-868a-5e6ec8e09cd4', 'onboarding.suggest', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a28d69-9cff-7e95-8805-a6394e3b9ed7', 'onboarding.follow_up', 'text', 'openai', 'gpt-6.2-sol')
ON CONFLICT ("task") DO NOTHING;
